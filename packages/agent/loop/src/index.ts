import type { KernelConfig, Plugin, PluginRegistry } from '@agentgo/core';
import type { Budget, Context, Dispatch, Run, RunStartInput, RunState, ToolCallOutcome } from '@agentgo/contract-agent';
import type { Principal } from '@agentgo/contract-auth';
import type { Bus, BusEvent } from '@agentgo/contract-bus';
import type { Mode, ModePolicy } from '@agentgo/contract-mode';
import type { ApiHandler } from '@agentgo/contract-protocol';
import type { ContentBlock, ModelRequest, Provider, ToolSpec } from '@agentgo/contract-provider';
import type { History, Lease, SessionStore, ToolResultBlock } from '@agentgo/contract-session';
import type { Tool } from '@agentgo/contract-tool';
import { newId } from '@agentgo/lib-ids';

const MAX_FINISHED_RUNS = 200;

interface Active {
  input: RunStartInput;
  state: RunState;
  controller: AbortController;
  principal?: Principal;
  cancelReason?: string;
}

interface Turn {
  blocks: ContentBlock[];
  usage: { inputTokens: number; outputTokens: number };
}

let stopApprovals: (() => void) | undefined;

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/agent-loop',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'run',
    provides: ['run', 'api'],
    requires: [
      '@agentgo/bus',
      '@agentgo/session',
      '@agentgo/history',
      '@agentgo/agent-dispatch',
      '@agentgo/agent-context',
      '@agentgo/agent-budget',
    ],
    api: {
      methods: [
        { name: 'run.start', description: '启动一次运行，立即返回运行状态（需要控制端）', returns: { run: 'RunState' } },
        { name: 'run.get', description: '读取运行状态' },
        { name: 'run.list', description: '运行列表，可按会话过滤' },
      ],
      events: [
        { topic: 'run.started', description: '运行开始' },
        { topic: 'run.delta', description: '流式增量：text / thinking' },
        { topic: 'run.block', description: '一个内容块定稿' },
        { topic: 'run.status', description: '运行状态变化' },
        { topic: 'run.cancelled', description: '运行被取消' },
        { topic: 'run.finished', description: '运行结束（完成、失败或取消）' },
      ],
    },
  },
  activate({ register, use, log, signal }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const config = use<KernelConfig>('config', 'config');
    const bus = use<Bus>('bus', 'bus');
    const sessions = use<SessionStore>('session', 'session');
    const history = use<History>('history', 'history');
    const dispatch = use<Dispatch>('dispatch', 'tool');
    const context = use<Context>('context', 'context');
    const budget = use<Budget>('budget', 'budget');
    const runs = new Map<string, Active>();

    const snapshot = (state: RunState): RunState => ({ ...state, usage: { ...state.usage } });

    const finish = (
      active: Active,
      status: 'completed' | 'cancelled' | 'failed',
      error?: { code: string; message: string },
    ): void => {
      const { state } = active;
      if (state.finishedAt !== undefined) return;
      state.status = status;
      state.error = error;
      state.finishedAt = Date.now();
      budget.release(state.id);
      if (status === 'cancelled') {
        bus.publish('run', 'run.cancelled', {
          runId: state.id,
          sessionId: state.sessionId,
          reason: error?.code ?? 'run.cancelled',
        });
      }
      bus.publish('run', 'run.finished', { run: snapshot(state) });

      const finished = [...runs.values()].filter((entry) => entry.state.finishedAt !== undefined);
      for (const entry of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED_RUNS))) {
        runs.delete(entry.state.id);
      }
    };

    const finishCancelled = (active: Active): void => {
      finish(active, 'cancelled', { code: active.cancelReason ?? 'run.cancelled', message: '运行已取消' });
    };

    const live = (sessionId: string): Active | undefined =>
      [...runs.values()].find((entry) => entry.state.sessionId === sessionId && entry.state.finishedAt === undefined);

    const resolveProvider = (id?: string): Provider | undefined => {
      const wanted = id ?? config.model?.provider;
      return wanted ? registry.get<Provider>('provider', wanted) : registry.list<Provider>('provider')[0]?.impl;
    };

    const execute = async (active: Active): Promise<void> => {
      const { state, input, controller } = active;
      const { signal: runSignal } = controller;
      try {
        const session = await sessions.get(state.sessionId);
        if (!session) throw fail('session.not_found', `会话不存在: ${state.sessionId}`);
        const mode = registry.get<Mode>('mode', session.mode);
        if (!mode) throw fail('run.mode_not_found', `模式未注册: ${session.mode}`);
        const provider = state.provider ? registry.get<Provider>('provider', state.provider) : undefined;
        if (!provider) throw fail('run.no_provider', `provider 不可用: ${state.provider ?? '（未指定）'}`);
        const policy = mode.policy();

        if (input.resumeRunId) {
          if (!runs.has(input.resumeRunId)) throw fail('run.not_found', `要续跑的运行不存在: ${input.resumeRunId}`);
        } else {
          const content = input.content ?? (input.prompt ? [{ type: 'text' as const, text: input.prompt }] : []);
          if (content.length === 0) throw fail('kernel.bad_request', 'prompt 与 content 至少给一个');
          await history.append(session.id, { role: 'user', content, runId: state.id });
        }

        const specs: ToolSpec[] = selectTools(registry, policy).map((tool) => ({
          name: tool.name,
          description: tool.description,
          input: tool.input,
        }));

        for (let step = 1; step <= policy.loop.maxSteps; step += 1) {
          if (runSignal.aborted) {
            finishCancelled(active);
            return;
          }
          state.usage.steps = step;

          const built = await context.build({
            sessionId: session.id,
            system: policy.persona,
            keepRounds: policy.context.keepRounds,
            summarize: policy.context.summarize,
          });
          const request: ModelRequest = {
            model: state.model ?? '',
            system: built.system,
            messages: built.messages,
            tools: specs.length > 0 ? specs : undefined,
            thinking: policy.model.requires.includes('thinking') ? true : undefined,
          };

          const turn = await streamTurn(provider, request, runSignal, (kind, text) => {
            bus.publish('run', 'run.delta', { runId: state.id, sessionId: state.sessionId, kind, text });
          });
          state.usage.inputTokens += turn.usage.inputTokens;
          state.usage.outputTokens += turn.usage.outputTokens;
          await budget.consume(state.id, turn.usage);

          const assistant = await history.append(session.id, { role: 'assistant', content: turn.blocks, runId: state.id });
          state.messageId = assistant.id;
          turn.blocks.forEach((block, index) => {
            bus.publish('run', 'run.block', {
              runId: state.id,
              sessionId: state.sessionId,
              messageId: assistant.id,
              index,
              block,
            });
          });

          const calls = turn.blocks.filter(isToolUse);
          if (calls.length === 0) {
            finish(active, 'completed');
            return;
          }

          const results: ToolResultBlock[] = [];
          let stop: { status: 'cancelled' | 'failed'; error: { code: string; message: string } } | undefined;

          for (const call of calls) {
            if (runSignal.aborted) {
              results.push({ type: 'tool_result', toolUseId: call.id, content: '运行已取消，工具没有执行', isError: true });
              continue;
            }
            const outcome = await dispatch
              .call({
                sessionId: session.id,
                runId: state.id,
                callId: call.id,
                agentId: state.agentId,
                tool: call.name,
                input: call.input,
                principal: active.principal,
                signal: runSignal,
                mode: policy.permissions,
              })
              .catch((error): ToolCallOutcome => ({ ok: false, output: `工具派发失败：${message(error)}` }));

            state.usage.toolCalls += 1;
            results.push({
              type: 'tool_result',
              toolUseId: call.id,
              content: outcome.output,
              isError: !outcome.ok,
              changeIds: outcome.changeIds,
            });

            if (outcome.timedOut) {
              stop = { status: 'cancelled', error: { code: 'approval_timeout', message: '审批超时，运行已取消' } };
              break;
            }
            try {
              await budget.consume(state.id, { toolCalls: 1 });
            } catch (error) {
              stop = { status: 'failed', error: { code: codeOf(error), message: message(error) } };
              break;
            }
          }

          // 每个 tool_use 都要有配对的 tool_result，否则续跑时上下文不合法
          for (const call of calls.slice(results.length)) {
            results.push({ type: 'tool_result', toolUseId: call.id, content: '运行已中止，工具没有执行', isError: true });
          }
          await history.append(session.id, { role: 'user', content: results, runId: state.id });

          if (stop) {
            finish(active, stop.status, stop.error);
            return;
          }
        }

        throw fail('run.max_steps', `超过模式允许的最大步数：${policy.loop.maxSteps}`);
      } catch (error) {
        if (runSignal.aborted) finishCancelled(active);
        else finish(active, 'failed', { code: codeOf(error), message: message(error) });
      }
    };

    const runner: Run = {
      id: 'run',

      async start(input: RunStartInput, ctx): Promise<RunState> {
        const session = await sessions.get(input.sessionId);
        if (!session) throw fail('session.not_found', `会话不存在: ${input.sessionId}`);
        registry.get<Lease>('lease', 'session.lease')?.assert(input.sessionId, ctx.connectionId);
        if (live(input.sessionId)) throw fail('run.busy', `会话 ${input.sessionId} 已有运行进行中`);

        const provider = resolveProvider(input.provider);
        if (!provider) throw fail('run.no_provider', '没有可用的模型 provider');
        const model = input.model ?? config.model?.model ?? (await provider.listModels())[0]?.id;
        if (!model) throw fail('run.no_model', `provider ${provider.id} 没有可用模型`);

        const runId = newId('run');
        await budget.acquire(runId, input.agentId);

        const state: RunState = {
          id: runId,
          sessionId: session.id,
          status: 'running',
          agentId: input.agentId,
          provider: provider.id,
          model,
          startedAt: Date.now(),
          usage: { inputTokens: 0, outputTokens: 0, toolCalls: 0, steps: 0 },
        };
        const active: Active = { input, state, controller: new AbortController(), principal: ctx.principal };
        runs.set(runId, active);
        bus.publish('run', 'run.started', { run: snapshot(state) });
        void execute(active).catch((error) => {
          log(`运行 ${runId} 收尾异常：${message(error)}`);
          finish(active, 'failed', { code: codeOf(error), message: message(error) });
        });
        return snapshot(state);
      },

      async get(runId: string): Promise<RunState | undefined> {
        const active = runs.get(runId);
        return active ? snapshot(active.state) : undefined;
      },

      async list(sessionId?: string): Promise<RunState[]> {
        return [...runs.values()]
          .filter((active) => sessionId === undefined || active.state.sessionId === sessionId)
          .map((active) => snapshot(active.state));
      },

      async cancel(runId: string, reason = 'cancelled'): Promise<RunState> {
        const active = runs.get(runId);
        if (!active) throw fail('run.not_found', `运行不存在: ${runId}`);
        if (active.state.finishedAt === undefined) {
          active.cancelReason = reason;
          active.controller.abort();
        }
        return snapshot(active.state);
      },

      active(sessionId: string): boolean {
        return live(sessionId) !== undefined;
      },
    };

    register<Run>('run', 'run', runner);

    stopApprovals = bus.subscribe('approval.*', (event: BusEvent) => {
      const data = isRecord(event.data) ? event.data : undefined;
      const runId =
        (typeof data?.runId === 'string' ? data.runId : undefined) ??
        (isRecord(data?.request) && typeof data.request.runId === 'string' ? data.request.runId : undefined);
      if (!runId) return;
      const active = runs.get(runId);
      if (!active || active.state.finishedAt !== undefined) return;
      const status = event.topic === 'approval.requested' ? 'waiting_approval' : 'running';
      if (active.state.status === status) return;
      active.state.status = status;
      bus.publish('run', 'run.status', { run: snapshot(active.state) });
    });

    signal.addEventListener('abort', () => {
      for (const active of runs.values()) active.controller.abort();
    });

    register<ApiHandler>('api', 'run.start', async (params, ctx) => ({
      run: await runner.start(parseStart(params), { principal: ctx.principal, connectionId: ctx.connectionId }),
    }));

    register<ApiHandler>('api', 'run.get', async (params) => {
      const runId = requireString(params, 'runId');
      const run = await runner.get(runId);
      if (!run) throw fail('run.not_found', `运行不存在: ${runId}`);
      return { run };
    });

    register<ApiHandler>('api', 'run.list', async (params) => ({
      runs: await runner.list(isRecord(params) && typeof params.sessionId === 'string' ? params.sessionId : undefined),
    }));

    log('运行循环就绪：模型流式 → 工具派发 → 历史落库');
  },
  deactivate() {
    stopApprovals?.();
    stopApprovals = undefined;
  },
};

async function streamTurn(
  provider: Provider,
  request: ModelRequest,
  signal: AbortSignal,
  onDelta: (kind: 'text' | 'thinking', text: string) => void,
): Promise<Turn> {
  const blocks: ContentBlock[] = [];
  const usage = { inputTokens: 0, outputTokens: 0 };
  let text: { type: 'text'; text: string } | undefined;
  let thinking: { type: 'thinking'; thinking: string; signature?: string } | undefined;

  for await (const event of provider.stream(request, { signal })) {
    switch (event.type) {
      case 'message_start':
      case 'message_stop':
        break;
      case 'text_delta':
        if (!text) {
          text = { type: 'text', text: '' };
          blocks.push(text);
        }
        text.text += event.text;
        onDelta('text', event.text);
        break;
      case 'thinking_delta':
        if (!thinking) {
          thinking = { type: 'thinking', thinking: '' };
          blocks.push(thinking);
        }
        thinking.thinking += event.thinking;
        onDelta('thinking', event.thinking);
        break;
      case 'thinking_stop':
        if (thinking && event.signature) thinking.signature = event.signature;
        thinking = undefined;
        break;
      case 'tool_use':
        text = undefined;
        thinking = undefined;
        blocks.push({ type: 'tool_use', id: event.id, name: event.name, input: event.input });
        break;
      case 'usage':
        usage.inputTokens += event.inputTokens;
        usage.outputTokens += event.outputTokens;
        break;
    }
  }

  return { blocks, usage };
}

function selectTools(registry: PluginRegistry, policy: ModePolicy): Tool[] {
  const { allow, deny } = policy.tools;
  return registry
    .list<Tool>('tool')
    .map(({ impl }) => impl)
    .filter((tool) => !deny?.includes(tool.name) && (!allow || allow.includes(tool.name)));
}

function isToolUse(block: ContentBlock): block is { type: 'tool_use'; id: string; name: string; input: unknown } {
  return block.type === 'tool_use';
}

function parseStart(params: unknown): RunStartInput {
  if (!isRecord(params)) throw fail('kernel.bad_request', 'params 必须是对象');
  const input: RunStartInput = { sessionId: requireString(params, 'sessionId') };

  if (typeof params.prompt === 'string') input.prompt = params.prompt;
  if (params.content !== undefined) {
    const content = params.content;
    if (!Array.isArray(content) || content.some((block) => !isRecord(block) || typeof block.type !== 'string')) {
      throw fail('kernel.bad_request', 'params.content 必须是内容块数组');
    }
    input.content = content as ContentBlock[];
  }
  for (const field of ['resumeRunId', 'provider', 'model', 'agentId'] as const) {
    const value = params[field];
    if (value === undefined) continue;
    if (typeof value !== 'string') throw fail('kernel.bad_request', `params.${field} 必须是字符串`);
    input[field] = value;
  }
  if (input.prompt === undefined && input.content === undefined && input.resumeRunId === undefined) {
    throw fail('kernel.bad_request', 'prompt、content 与 resumeRunId 至少给一个');
  }
  return input;
}

function requireString(params: unknown, field: string): string {
  if (!isRecord(params) || typeof params[field] !== 'string') {
    throw fail('kernel.bad_request', `params.${field} 必须是字符串`);
  }
  return params[field] as string;
}

function codeOf(error: unknown): string {
  return isRecord(error) && typeof error.code === 'string' ? error.code : 'kernel.internal';
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(code: string, text: string): Error {
  return Object.assign(new Error(text), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
