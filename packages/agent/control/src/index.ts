import type { KernelConfig, Plugin, PluginRegistry } from '@agentgo/core';
import type { Run, RunState } from '@agentgo/contract-agent';
import type { Bus, BusEvent } from '@agentgo/contract-bus';
import type { ApiHandler } from '@agentgo/contract-protocol';
import type { Lease } from '@agentgo/contract-session';

const DEFAULT_TIMEOUT_MS = 600_000;

let stopWatching: (() => void) | undefined;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/agent-control',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'run',
    provides: ['api'],
    requires: ['@agentgo/bus', '@agentgo/agent-loop'],
    api: {
      methods: [{ name: 'run.cancel', description: '取消一次运行（需要控制端）', returns: { run: 'RunState' } }],
      events: [{ topic: 'run.timeout', description: '运行超过上限被取消' }],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const config = use<KernelConfig>('config', 'config');
    const bus = use<Bus>('bus', 'bus');
    const runner = use<Run>('run', 'run');
    const timeoutMs = config.runTimeoutMs ?? DEFAULT_TIMEOUT_MS;

    const clear = (runId: string): void => {
      const timer = timers.get(runId);
      if (timer) clearTimeout(timer);
      timers.delete(runId);
    };

    stopWatching = bus.subscribe('run.*', (event: BusEvent) => {
      const run = isRecord(event.data) && isRecord(event.data.run) ? (event.data.run as unknown as RunState) : undefined;
      if (!run) return;
      if (event.topic === 'run.started') {
        clear(run.id);
        timers.set(
          run.id,
          setTimeout(() => {
            timers.delete(run.id);
            bus.publish('run', 'run.timeout', { runId: run.id, sessionId: run.sessionId, timeoutMs });
            void runner.cancel(run.id, 'run_timeout').catch(() => undefined);
          }, timeoutMs),
        );
      } else if (event.topic === 'run.finished') {
        clear(run.id);
      }
    });

    register<ApiHandler>('api', 'run.cancel', async (params, ctx) => {
      const runId = requireString(params, 'runId');
      const state = await runner.get(runId);
      if (!state) throw fail('run.not_found', `运行不存在: ${runId}`);
      registry.get<Lease>('lease', 'session.lease')?.assert(state.sessionId, ctx.connectionId);
      const reason = isRecord(params) && typeof params.reason === 'string' ? params.reason : 'cancelled';
      return { run: await runner.cancel(runId, reason) };
    });

    log(`运行控制就绪：单次运行上限 ${Math.round(timeoutMs / 1000)} 秒`);
  },
  deactivate() {
    stopWatching?.();
    stopWatching = undefined;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  },
};

function requireString(params: unknown, field: string): string {
  if (!isRecord(params) || typeof params[field] !== 'string') {
    throw fail('kernel.bad_request', `params.${field} 必须是字符串`);
  }
  return params[field] as string;
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
