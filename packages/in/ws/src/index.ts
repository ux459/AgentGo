import type { KernelConfig, Plugin, PluginRegistry } from '@agentgo/core';
import { WsTransport } from './server.ts';

let transport: WsTransport | undefined;

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/in-ws',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'ws',
    provides: ['transport'],
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const config = use<KernelConfig>('config', 'config');
    transport = new WsTransport(registry, config, log);
    register('transport', 'ws', transport);
  },
  async deactivate() {
    await transport?.shutdown();
    transport = undefined;
  },
};
