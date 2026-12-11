export const UI_API = '1.0.0';

export interface UiManifest {
  name: string;
  version: string;
  /** 宿主 uiApi 版本范围，例如 ^1.0.0 */
  uiApi: string;
  /** 依赖的内核插件名；内核未加载则不激活 */
  requires?: string[];
  slots?: string[];
}

export interface UiHostContext {
  /** 注册插槽贡献 */
  register(slot: string, id: string, contribution: unknown): void;
  /** 取宿主服务（kernel 客户端、router、theme、i18n、toast…）；缺失即抛错 */
  use<T>(name: string): T;
  /** 取可选服务；缺失返回 undefined */
  tryUse<T>(name: string): T | undefined;
  log(message: string): void;
}

export interface UiPlugin {
  readonly manifest: UiManifest;
  activate(ctx: UiHostContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
}
