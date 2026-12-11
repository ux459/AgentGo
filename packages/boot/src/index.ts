import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { CORE_API, PluginRegistry, type KernelConfig, type Plugin } from '@agentgo/core';
import type { Bus } from '@agentgo/contract-bus';

interface BootConfig extends KernelConfig {
  plugins: string[];
}

const configPath = process.env.AGENTGO_CONFIG ?? fileURLToPath(new URL('../../../agentgo.config.json', import.meta.url));
const config = await loadConfig(configPath);

const registry = new PluginRegistry(CORE_API);
registry.provide('registry', 'registry', registry, 'boot');
registry.provide('config', 'config', config, 'boot');

for (const plugin of sortByDependencies(await resolvePlugins(config.plugins))) {
  await registry.load(plugin);
  registry.get<Bus>('bus', 'bus')?.publish('kernel', 'kernel.plugin.loaded', { plugin: plugin.manifest });
}

console.log(`AgentGo 内核 ${CORE_API} 已启动，${registry.loaded().length} 个插件`);

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void shutdown();
  });
}

async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const manifest of [...registry.loaded()].reverse()) {
    try {
      await registry.unload(manifest.name);
    } catch (error) {
      console.error(`卸载 ${manifest.name} 失败`, error);
    }
  }
  process.exit(0);
}

async function loadConfig(path: string): Promise<BootConfig> {
  const raw = JSON.parse(await readFile(path, 'utf8')) as Partial<BootConfig>;
  return {
    host: process.env.AGENTGO_HOST ?? raw.host ?? '127.0.0.1',
    port: Number(process.env.AGENTGO_PORT ?? raw.port ?? 4096),
    dataDir: expandHome(process.env.AGENTGO_DATA_DIR ?? raw.dataDir ?? '~/.agentgo'),
    callTimeoutMs: raw.callTimeoutMs ?? 120_000,
    approvalTimeoutMs: raw.approvalTimeoutMs ?? 300_000,
    runTimeoutMs: raw.runTimeoutMs ?? 600_000,
    model: raw.model,
    plugins: raw.plugins ?? [],
  };
}

async function resolvePlugins(names: string[]): Promise<Plugin[]> {
  const plugins: Plugin[] = [];
  for (const name of names) {
    const module = (await import(name)) as { plugin?: Plugin };
    if (!module.plugin) {
      throw new Error(`${name} 没有导出 plugin`);
    }
    if (module.plugin.manifest.name !== name) {
      throw new Error(`配置项 ${name} 与插件名 ${module.plugin.manifest.name} 不一致`);
    }
    plugins.push(module.plugin);
  }
  return plugins;
}

/** 按 requires 拓扑排序；配置顺序作为同层优先级 */
function sortByDependencies(plugins: Plugin[]): Plugin[] {
  const names = new Set(plugins.map((plugin) => plugin.manifest.name));
  const loaded = new Set<string>();
  const pending = [...plugins];
  const ordered: Plugin[] = [];

  while (pending.length > 0) {
    const index = pending.findIndex((plugin) =>
      (plugin.manifest.requires ?? []).every((dependency) => !names.has(dependency) || loaded.has(dependency)),
    );
    if (index < 0) {
      throw new Error(`插件依赖成环: ${pending.map((plugin) => plugin.manifest.name).join(', ')}`);
    }
    const [plugin] = pending.splice(index, 1);
    ordered.push(plugin);
    loaded.add(plugin.manifest.name);
  }
  return ordered;
}

function expandHome(path: string): string {
  return path.startsWith('~/') ? `${homedir()}/${path.slice(2)}` : path;
}
