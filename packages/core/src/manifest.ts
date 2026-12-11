export type Capability = 'tool' | 'provider' | 'adapter';

export interface PluginManifest {
  /** 包名，例如 @agentgo/tool-fs-read */
  name: string;
  version: string;
  /** 依赖的 core 契约版本范围，例如 ^0.1.0 */
  coreApi: string;
  provides: Capability[];
}

export interface PluginContext {
  coreApi: string;
  register<T>(capability: Capability, id: string, impl: T): void;
  log(message: string): void;
}

export interface Plugin {
  manifest: PluginManifest;
  activate(ctx: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}
