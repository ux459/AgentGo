import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Dispatch, ToolCallInput, ToolCallOutcome } from '@agentgo/contract-agent';
import type { Bus } from '@agentgo/contract-bus';
import type { Changes } from '@agentgo/contract-changes';
import type { Approval, ApprovalPreview, Permission } from '@agentgo/contract-permission';
import type { SessionStore } from '@agentgo/contract-session';
import type { Effect, Tool, ToolResult } from '@agentgo/contract-tool';

const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_OUTPUT_LINES = 2000;
const MAX_PREVIEW_BYTES = 16 * 1024;
const TRUNCATION_MARK = '\n…[输出已截断]';

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/agent-dispatch',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'tool',
    provides: ['dispatch'],
    requires: ['@agentgo/bus', '@agentgo/permission', '@agentgo/approval'],
    api: {
      events: [
        { topic: 'tool.started', description: '工具调用开始' },
        { topic: 'tool.progress', description: '工具进度' },
        { topic: 'tool.finished', description: '工具调用结束' },
      ],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const bus = use<Bus>('bus', 'bus');
    const permission = use<Permission>('permission', 'permission');
    const approval = use<Approval>('approval', 'approval');
    const locks = new Map<string, Promise<void>>();

    /** exclusive 工具独占工作区：同一工作区串行，safe 工具不受影响 */
    const withWorkspaceLock = async <T>(workspace: string, task: () => Promise<T>): Promise<T> => {
      const previous = locks.get(workspace) ?? Promise.resolve();
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const chain = previous.then(() => gate);
      locks.set(workspace, chain);
      await previous;
      try {
        return await task();
      } finally {
        release();
        if (locks.get(workspace) === chain) locks.delete(workspace);
      }
    };

    const dispatch: Dispatch = {
      id: 'tool',

      async call(input: ToolCallInput): Promise<ToolCallOutcome> {
        const startedAt = Date.now();
        const base = {
          sessionId: input.sessionId,
          runId: input.runId,
          callId: input.callId,
          agentId: input.agentId,
          tool: input.tool,
        };

        const finish = (
          ok: boolean,
          output: string,
          extra: { changeIds?: string[]; timedOut?: boolean; failure?: { code: string; message: string } } = {},
        ): ToolCallOutcome => {
          const outcome: ToolCallOutcome = { ok, output, changeIds: extra.changeIds, timedOut: extra.timedOut };
          bus.publish('tool', 'tool.finished', {
            ...base,
            ok,
            output,
            changeIds: extra.changeIds,
            failure: extra.failure,
            durationMs: Date.now() - startedAt,
          });
          return outcome;
        };

        const tool = registry.get<Tool>('tool', input.tool);
        if (!tool) return finish(false, `工具不存在：${input.tool}`);

        const session = await registry.get<SessionStore>('session', 'session')?.get(input.sessionId);
        if (!session) return finish(false, `会话不存在：${input.sessionId}`);

        bus.publish('tool', 'tool.started', { ...base, effects: tool.effects, input: input.input });

        const paths = tool.paths?.(input.input) ?? [];
        const verdict = await permission.decide({
          tool: tool.name,
          effects: tool.effects,
          workspace: session.workspace,
          paths,
          principal: input.principal,
          sessionId: input.sessionId,
          mode: input.mode,
        });

        if (verdict.decision === 'deny') {
          return finish(false, `权限拒绝（${verdict.reason ?? 'permission.denied'}）：${tool.name}`, {
            failure: { code: verdict.reason ?? 'permission.denied', message: `权限拒绝：${tool.name}` },
          });
        }

        if (verdict.decision === 'ask') {
          const outcome = await approval.request(
            {
              sessionId: input.sessionId,
              runId: input.runId,
              callId: input.callId,
              agentId: input.agentId,
              tool: tool.name,
              input: input.input,
              effects: tool.effects,
              risk: riskOf(tool.effects),
              preview: await buildPreview(tool, input.input, session.workspace),
            },
            { signal: input.signal },
          );
          if (outcome.decision !== 'allow') {
            const reason = outcome.reason ?? 'denied';
            return finish(false, `用户没有放行 ${tool.name}（${reason}）`, {
              timedOut: reason === 'approval_timeout',
              failure: { code: 'tool.denied', message: reason },
            });
          }
        }

        const execute = async (): Promise<ToolCallOutcome> => {
          const changes = registry.get<Changes>('changes', 'changes');
          const capture = tool.effects.includes('edit')
            ? await changes?.capture({ workspace: session.workspace, paths })
            : undefined;

          let result: ToolResult;
          try {
            result = await tool.run(input.input, {
              workspace: session.workspace,
              signal: input.signal,
              emit: (progress) => bus.publish('tool', 'tool.progress', { ...base, ...progress }),
              principal: input.principal,
              sessionId: input.sessionId,
              runId: input.runId,
              callId: input.callId,
              agentId: input.agentId,
            });
          } catch (error) {
            result = { ok: false, failure: { code: 'tool.crashed', message: message(error) } };
          }

          let changeIds: string[] | undefined;
          if (capture && changes) {
            try {
              const changeSet = await changes.commit({
                capture,
                sessionId: input.sessionId,
                runId: input.runId,
                owner: input.agentId ?? 'agent',
                tool: tool.name,
              });
              if (changeSet) changeIds = [changeSet.id];
            } catch (error) {
              log(`变更捕获失败：${message(error)}`);
            }
          }

          const output = truncate(
            result.ok
              ? (result.output ?? '（无输出）')
              : `${result.failure?.code ?? 'tool.failed'}：${result.failure?.message ?? '未知错误'}`,
          );
          return finish(result.ok, output, { changeIds, failure: result.failure });
        };

        return tool.concurrency === 'exclusive'
          ? withWorkspaceLock(session.workspace, execute)
          : execute();
      },
    };

    register<Dispatch>('dispatch', 'tool', dispatch);
    log('工具派发就绪：权限判定 → 审批 → 执行 → 变更捕获');
  },
};

async function buildPreview(tool: Tool, input: unknown, workspace: string): Promise<ApprovalPreview> {
  const custom = await tool.previewText?.(input, { workspace });
  const content = custom ?? defaultPreview(tool, input);
  return {
    kind: tool.preview,
    content: content.length > MAX_PREVIEW_BYTES ? `${content.slice(0, MAX_PREVIEW_BYTES)}\n…[预览已截断]` : content,
  };
}

function defaultPreview(tool: Tool, input: unknown): string {
  if (tool.preview === 'none') return '';
  if (tool.preview === 'command' && isRecord(input) && typeof input.command === 'string') {
    const args = Array.isArray(input.args) ? input.args.filter((arg): arg is string => typeof arg === 'string') : [];
    return [input.command, ...args].join(' ');
  }
  return JSON.stringify(input, null, 2) ?? '';
}

function riskOf(effects: Effect[]): 'low' | 'medium' | 'high' {
  if (effects.includes('exec') || effects.includes('host')) return 'high';
  if (effects.includes('edit') || effects.includes('network')) return 'medium';
  return 'low';
}

function truncate(text: string): string {
  let output = text;
  const lines = output.split('\n');
  if (lines.length > MAX_OUTPUT_LINES) {
    output = `${lines.slice(0, MAX_OUTPUT_LINES).join('\n')}${TRUNCATION_MARK}`;
  }
  if (Buffer.byteLength(output, 'utf8') > MAX_OUTPUT_BYTES) {
    output = `${Buffer.from(output, 'utf8').subarray(0, MAX_OUTPUT_BYTES).toString('utf8')}${TRUNCATION_MARK}`;
  }
  return output;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
