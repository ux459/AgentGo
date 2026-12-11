import { satisfies } from './semver.ts';
import type { Capability, Plugin, PluginContext } from './manifest.ts';

export class PluginRegistry {
  readonly coreApi: string;
  private readonly plugins = new Map<string, Plugin>();
  private readonly impls = new Map<Capability, Map<string, unknown>>();
  private readonly owned = new Map<string, Map<Capability, Set<string>>>();

  constructor(coreApi: string) {
    this.coreApi = coreApi;
  }

  async load(plugin: Plugin): Promise<void> {
    const { manifest } = plugin;
    if (this.plugins.has(manifest.name)) {
      throw new Error(`插件已加载: ${manifest.name}`);
    }
    if (!satisfies(this.coreApi, manifest.coreApi)) {
      throw new Error(`core 契约不兼容: ${manifest.name} 需要 ${manifest.coreApi}，当前 ${this.coreApi}`);
    }

    const own = new Map<Capability, Set<string>>();
    const ctx: PluginContext = {
      coreApi: this.coreApi,
      register: (capability, id, impl) => {
        if (!manifest.provides.includes(capability)) {
          throw new Error(`${manifest.name} 未声明提供 ${capability}`);
        }
        let bucket = this.impls.get(capability);
        if (!bucket) {
          bucket = new Map();
          this.impls.set(capability, bucket);
        }
        if (bucket.has(id)) {
          throw new Error(`${capability} 已存在: ${id}`);
        }
        bucket.set(id, impl);

        let ids = own.get(capability);
        if (!ids) {
          ids = new Set();
          own.set(capability, ids);
        }
        ids.add(id);
      },
      log: (message) => console.log(`[${manifest.name}] ${message}`),
    };

    try {
      await plugin.activate(ctx);
    } catch (error) {
      this.release(own);
      throw error;
    }

    this.plugins.set(manifest.name, plugin);
    this.owned.set(manifest.name, own);
  }

  async unload(name: string): Promise<void> {
    const plugin = this.plugins.get(name);
    if (!plugin) {
      throw new Error(`插件未加载: ${name}`);
    }
    try {
      await plugin.deactivate?.();
    } finally {
      this.release(this.owned.get(name));
      this.owned.delete(name);
      this.plugins.delete(name);
    }
  }

  loaded(): string[] {
    return [...this.plugins.keys()];
  }

  list<T>(capability: Capability): Array<{ id: string; impl: T }> {
    return [...(this.impls.get(capability) ?? [])].map(([id, impl]) => ({ id, impl: impl as T }));
  }

  get<T>(capability: Capability, id: string): T | undefined {
    return this.impls.get(capability)?.get(id) as T | undefined;
  }

  private release(own: Map<Capability, Set<string>> | undefined): void {
    for (const [capability, ids] of own ?? []) {
      const bucket = this.impls.get(capability);
      for (const id of ids) {
        bucket?.delete(id);
      }
    }
  }
}
