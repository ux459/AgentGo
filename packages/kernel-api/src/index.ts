import { KernelError, type Plugin, type PluginRegistry } from '@agentgo/core';
import { matchesTopic, type Bus } from '@agentgo/contract-bus';
import type { ApiHandler } from '@agentgo/contract-protocol';
import type { Transport } from '@agentgo/contract-transport';

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/kernel-api',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'kernel',
    provides: ['api'],
    requires: ['@agentgo/bus'],
    api: {
      methods: [
        { name: 'kernel.ping', description: '连通性探测', returns: { pong: true, ts: 'number' } },
        { name: 'kernel.plugins.list', description: '已加载插件的 manifest', returns: { plugins: 'PluginManifest[]' } },
        { name: 'kernel.capabilities', description: '按种类列出已注册能力', returns: { kinds: 'Record<kind, {id, plugin}[]>' } },
        {
          name: 'kernel.events.subscribe',
          description: '订阅事件，可带 since 续传',
          params: { topics: 'string[]', since: 'number?' },
          returns: { topics: 'string[]', lastSeq: 'number' },
        },
      ],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const bus = use<Bus>('bus', 'bus');

    register<ApiHandler>('api', 'kernel.ping', () => ({ pong: true, ts: Date.now() }));

    register<ApiHandler>('api', 'kernel.plugins.list', () => ({ plugins: registry.loaded() }));

    register<ApiHandler>('api', 'kernel.capabilities', () => {
      const kinds: Record<string, Array<{ id: string; plugin: string }>> = {};
      for (const kind of registry.kinds()) {
        kinds[kind] = registry.list(kind).map(({ id, plugin }) => ({ id, plugin }));
      }
      return { kinds };
    });

    register<ApiHandler>('api', 'kernel.events.subscribe', (params, ctx) => {
      const { topics, since } = parseSubscribe(params);
      const transport = ctx.transport ? registry.get<Transport>('transport', ctx.transport) : undefined;
      if (!transport || !ctx.connectionId) {
        throw new KernelError('kernel.bad_request', '该方法只能经连接型传输调用');
      }

      if (since !== undefined) {
        const events = bus.replay(since);
        if (!events) {
          throw new KernelError('kernel.resync_required', `续传起点 ${since} 超出事件缓冲`);
        }
        for (const event of events) {
          if (!topics.some((pattern) => matchesTopic(pattern, event.topic))) continue;
          transport.send(ctx.connectionId, {
            v: 1,
            type: 'event',
            seq: event.seq,
            plugin: event.plugin,
            topic: event.topic,
            data: event.data,
            ts: event.ts,
          });
        }
      }

      transport.subscribe(ctx.connectionId, topics);
      return { topics, lastSeq: bus.lastSeq() };
    });

    log('已注册 kernel.* 方法');
  },
};

function parseSubscribe(params: unknown): { topics: string[]; since?: number } {
  if (!isRecord(params) || !Array.isArray(params.topics) || params.topics.some((topic) => typeof topic !== 'string')) {
    throw new KernelError('kernel.bad_request', 'params.topics 必须是字符串数组');
  }
  const { since } = params;
  if (since !== undefined && typeof since !== 'number') {
    throw new KernelError('kernel.bad_request', 'params.since 必须是数字');
  }
  return { topics: params.topics as string[], since: since as number | undefined };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
