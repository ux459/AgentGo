import { KernelError } from './errors.ts';
import { satisfies } from './semver.ts';
import type { Plugin, PluginContext, PluginManifest } from './manifest.ts';

export interface Registration<T> {
  id: string;
  impl: T;
  plugin: string;
}

interface Entry {
  impl: unknown;
  plugin: string;
}

export class PluginRegistry {
  readonly coreApi: string;
  private readonly plugins = new Map<string, Plugin>();
  private readonly impls = new Map<string, Map<string, Entry>>();
  private readonly owned = new Map<string, Map<string, Set<string>>>();
  private readonly controllers = new Map<string, AbortController>();

  constructor(coreApi: string) {
    this.coreApi = coreApi;
  }

  /** 内核级服务，由 boot 在装载插件之前提供；不受命名空间与 provides 约束 */
  provide<T>(kind: string, id: string, impl: T, owner: string): void {
    this.put(kind, id, impl, owner);
  }

  async load(plugin: Plugin): Promise<void> {
    const { manifest } = plugin;
    if (this.plugins.has(manifest.name)) {
      throw new KernelError('kernel.plugin_duplicate', `插件已加载: ${manifest.name}`);
    }
    if (!satisfies(this.coreApi, manifest.coreApi)) {
      throw new KernelError(
        'kernel.core_api_mismatch',
        `内核契约不兼容: ${manifest.name} 需要 ${manifest.coreApi}，当前 ${this.coreApi}`,
      );
    }
    for (const dependency of manifest.requires ?? []) {
      if (!this.plugins.has(dependency)) {
        throw new KernelError('kernel.dependency_missing', `${manifest.name} 依赖的插件未加载: ${dependency}`);
      }
    }

    const controller = new AbortController();
    const own = new Map<string, Set<string>>();
    const ctx: PluginContext = {
      coreApi: this.coreApi,
      register: (kind, id, impl) => {
        if (!manifest.provides.includes(kind)) {
          throw new KernelError('kernel.capability_not_declared', `${manifest.name} 未声明提供 ${kind}`);
        }
        if (id !== manifest.namespace && !id.startsWith(`${manifest.namespace}.`)) {
          throw new KernelError(
            'kernel.namespace_violation',
            `${manifest.name} 注册的 ${kind}:${id} 越出命名空间 ${manifest.namespace}`,
          );
        }
        this.put(kind, id, impl, manifest.name);

        let ids = own.get(kind);
        if (!ids) {
          ids = new Set();
          own.set(kind, ids);
        }
        ids.add(id);
      },
      use: <T>(kind: string, id: string): T => {
        const entry = this.impls.get(kind)?.get(id);
        if (!entry) {
          throw new KernelError('kernel.capability_not_found', `能力不存在: ${kind}:${id}`);
        }
        return entry.impl as T;
      },
      log: (message) => console.log(`[${manifest.name}] ${message}`),
      signal: controller.signal,
    };

    try {
      await plugin.activate(ctx);
    } catch (error) {
      this.release(own);
      throw error;
    }

    this.plugins.set(manifest.name, plugin);
    this.owned.set(manifest.name, own);
    this.controllers.set(manifest.name, controller);
  }

  async unload(name: string): Promise<void> {
    const plugin = this.plugins.get(name);
    if (!plugin) {
      throw new KernelError('kernel.plugin_not_found', `插件未加载: ${name}`);
    }
    this.controllers.get(name)?.abort();
    try {
      await plugin.deactivate?.();
    } finally {
      this.release(this.owned.get(name));
      this.owned.delete(name);
      this.controllers.delete(name);
      this.plugins.delete(name);
    }
  }

  loaded(): PluginManifest[] {
    return [...this.plugins.values()].map((plugin) => plugin.manifest);
  }

  manifest(name: string): PluginManifest | undefined {
    return this.plugins.get(name)?.manifest;
  }

  kinds(): string[] {
    return [...this.impls.keys()];
  }

  list<T>(kind: string): Registration<T>[] {
    return [...(this.impls.get(kind) ?? [])].map(([id, entry]) => ({
      id,
      impl: entry.impl as T,
      plugin: entry.plugin,
    }));
  }

  get<T>(kind: string, id: string): T | undefined {
    return this.impls.get(kind)?.get(id)?.impl as T | undefined;
  }

  owner(kind: string, id: string): string | undefined {
    return this.impls.get(kind)?.get(id)?.plugin;
  }

  private put(kind: string, id: string, impl: unknown, plugin: string): void {
    let bucket = this.impls.get(kind);
    if (!bucket) {
      bucket = new Map();
      this.impls.set(kind, bucket);
    }
    if (bucket.has(id)) {
      throw new KernelError('kernel.capability_duplicate', `${kind} 已存在: ${id}`);
    }
    bucket.set(id, { impl, plugin });
  }

  private release(own: Map<string, Set<string>> | undefined): void {
    for (const [kind, ids] of own ?? []) {
      const bucket = this.impls.get(kind);
      for (const id of ids) {
        bucket?.delete(id);
      }
      if (bucket && bucket.size === 0) {
        this.impls.delete(kind);
      }
    }
  }
}
