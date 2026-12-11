import { CORE_API, PluginRegistry } from '@agentgo/core';
import { startHttpChannel } from '@agentgo/in';
import { fsReadPlugin } from '@agentgo/tool-fs-read';
import { openAiProviderPlugin } from '@agentgo/provider-openai';
import { desktopAdapterPlugin } from '@agentgo/adapter-desktop';

const registry = new PluginRegistry(CORE_API);

for (const plugin of [fsReadPlugin, openAiProviderPlugin, desktopAdapterPlugin]) {
  await registry.load(plugin);
}

const port = Number(process.env.AGENTGO_PORT ?? 4096);
startHttpChannel({ registry, port });
console.log(`AgentGo core ${CORE_API} 已启动，监听 127.0.0.1:${port}`);
