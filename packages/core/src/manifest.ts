export interface PluginManifest {
  /** 包名，例如 @agentgo/tool-fs-read */
  name: string;
  version: string;
  /** 依赖的内核契约版本范围，例如 ^0.0.1 */
  coreApi: string;
  /** 命名空间，必填；注册 id 与 topic 都以它开头 */
  namespace: string;
  /** 声明提供的能力种类（开放字符串） */
  provides: string[];
  /** 依赖的插件包名；装载时必须已加载 */
  requires?: string[];
  /** 自描述：对外方法与事件，内核不解释 */
  api?: {
    methods?: Array<{ name: string; description?: string; params?: unknown; returns?: unknown }>;
    events?: Array<{ topic: string; description?: string; data?: unknown }>;
  };
  /** UI 段，原样存取，由 ui-serve 与宿主解释 */
  ui?: unknown;
}

export interface PluginContext {
  readonly coreApi: string;
  /** 注册能力实现；只能注册 manifest.provides 里声明过的种类 */
  register<T>(kind: string, id: string, impl: T): void;
  /** 取已注册的能力（由更早装载的插件提供）；缺失即抛错 */
  use<T>(kind: string, id: string): T;
  log(message: string): void;
  /** 插件被卸载或内核关闭时中止 */
  readonly signal: AbortSignal;
}

export interface Plugin {
  readonly manifest: PluginManifest;
  activate(ctx: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}
