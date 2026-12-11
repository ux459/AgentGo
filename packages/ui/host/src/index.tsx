import { Component, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createStore, useStore } from 'zustand';
import { UI_API, type UiHostContext, type UiPlugin } from '@agentgo/contract-ui';
import { satisfies, type SlotEntry } from '@agentgo/ui-kit';
import './base.css';

interface HostState {
  slots: Record<string, SlotEntry[]>;
  services: Record<string, unknown>;
  status: 'bootstrapping' | 'ready' | 'failed';
  message?: string;
  register(slot: string, id: string, contribution: unknown): void;
  provide(name: string, impl: unknown): void;
  setStatus(status: HostState['status'], message?: string): void;
}

const EMPTY: SlotEntry[] = [];

const store = createStore<HostState>((set) => ({
  slots: {},
  services: {},
  status: 'bootstrapping',
  register(slot, id, contribution) {
    set((state) => {
      const list = state.slots[slot] ?? [];
      const next = list.some((entry) => entry.id === id)
        ? list.map((entry) => (entry.id === id ? { id, contribution } : entry))
        : [...list, { id, contribution }];
      return { slots: { ...state.slots, [slot]: next } };
    });
  },
  provide(name, impl) {
    set((state) => ({ services: { ...state.services, [name]: impl } }));
  },
  setStatus(status, message) {
    set({ status, message });
  },
}));

function log(message: string): void {
  console.log(`[ui-host] ${message}`);
}

/** 宿主服务：插件之间只通过它互相找得到 */
export interface HostService {
  readonly uiApi: string;
  provide<T>(name: string, impl: T): void;
  use<T>(name: string): T;
  tryUse<T>(name: string): T | undefined;
  register(slot: string, id: string, contribution: unknown): void;
  slots(slot: string): SlotEntry[];
  useSlots(slot: string): SlotEntry[];
  useService<T>(name: string): T;
  log(message: string): void;
}

const host: HostService = {
  uiApi: UI_API,
  provide: (name, impl) => store.getState().provide(name, impl),
  use<T>(name: string): T {
    const impl = store.getState().services[name];
    if (impl === undefined) throw new Error(`宿主服务不存在: ${name}`);
    return impl as T;
  },
  tryUse<T>(name: string): T | undefined {
    return store.getState().services[name] as T | undefined;
  },
  register: (slot, id, contribution) => store.getState().register(slot, id, contribution),
  slots: (slot) => store.getState().slots[slot] ?? EMPTY,
  useSlots: (slot) => useStore(store, (state) => state.slots[slot] ?? EMPTY),
  useService<T>(name: string): T {
    const impl = useStore(store, (state) => state.services[name]);
    if (impl === undefined) throw new Error(`宿主服务不存在: ${name}`);
    return impl as T;
  },
  log,
};

const context: UiHostContext = {
  register: host.register,
  use: host.use,
  tryUse: host.tryUse,
  provide: host.provide,
  log,
};

store.getState().provide('host', host);

interface ManifestEntry {
  name: string;
  entry: string;
  styles?: string[];
  /** 引导插件：内核未鉴权时也要能装载（连接、配对） */
  bootstrap?: boolean;
}

interface UiBuildManifest {
  uiApi: string;
  host: { entry: string; styles?: string[] };
  vendor?: { styles?: string[] };
  plugins: ManifestEntry[];
}

const base = new URL('.', import.meta.url);

function assetUrl(path: string, ticket?: string): string {
  const url = new URL(path, base);
  if (ticket) url.searchParams.set('ticket', ticket);
  return url.href;
}

function injectStyle(path: string, ticket?: string): void {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = assetUrl(path, ticket);
  document.head.appendChild(link);
}

/** 内核连接的最小探针：宿主只依赖这几点，不依赖具体插件的类型 */
interface KernelProbe {
  status: string;
  ticket?: string;
  pluginNames(): string[];
  onStatus?(handler: (status: string) => void): () => void;
}

const loaded = new Set<string>();

async function loadPlugin(entry: ManifestEntry): Promise<void> {
  if (loaded.has(entry.name)) return;
  loaded.add(entry.name);

  const kernel = host.tryUse<KernelProbe>('kernel');
  const ticket = kernel?.ticket;

  for (const style of entry.styles ?? []) injectStyle(style, ticket);

  const module = (await import(assetUrl(entry.entry, ticket))) as { plugin?: UiPlugin };
  const plugin = module.plugin;
  if (!plugin?.manifest) {
    log(`${entry.name} 没有导出 plugin`);
    return;
  }

  const { manifest } = plugin;
  if (!satisfies(UI_API, manifest.uiApi)) {
    log(`跳过 ${manifest.name}：需要 uiApi ${manifest.uiApi}，宿主是 ${UI_API}`);
    return;
  }

  const required = manifest.requires ?? [];
  if (required.length > 0) {
    const available = kernel?.pluginNames() ?? [];
    const missing = required.filter((name) => !available.includes(name));
    if (missing.length > 0) {
      log(`跳过 ${manifest.name}：内核未加载 ${missing.join('、')}`);
      return;
    }
  }

  try {
    await plugin.activate(context);
    log(`已装载 ${manifest.name}`);
  } catch (error) {
    log(`${manifest.name} 激活失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** 等内核连接离开 connecting；最多等 4 秒，超时按未就绪处理 */
function settled(kernel: KernelProbe): Promise<void> {
  if (kernel.status !== 'connecting') return Promise.resolve();
  return new Promise<void>((resolve) => {
    const off = kernel.onStatus?.((status) => {
      if (status === 'connecting') return;
      off?.();
      clearTimeout(timer);
      resolve();
    });
    const timer = setTimeout(() => {
      off?.();
      resolve();
    }, 4000);
  });
}

async function boot(): Promise<void> {
  try {
    const response = await fetch(assetUrl('manifest.json'));
    if (!response.ok) throw new Error(`manifest 读取失败: ${response.status}`);
    const manifest = (await response.json()) as UiBuildManifest;

    for (const style of manifest.vendor?.styles ?? []) injectStyle(style);

    const rest = manifest.plugins.filter((entry) => !entry.bootstrap);
    for (const entry of manifest.plugins.filter((candidate) => candidate.bootstrap)) {
      try {
        await loadPlugin(entry);
      } catch (error) {
        log(`${entry.name} 装载失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const kernel = host.tryUse<KernelProbe>('kernel');
    if (kernel) {
      await settled(kernel);
      if (kernel.status !== 'ready') {
        log(`内核未就绪（${kernel.status}），其余插件等鉴权通过后再装载`);
        kernel.onStatus?.((status) => {
          if (status === 'ready') void loadRest(rest);
        });
        store.getState().setStatus('ready');
        return;
      }
    }

    await loadRest(rest);
    store.getState().setStatus('ready');
  } catch (error) {
    store.getState().setStatus('failed', error instanceof Error ? error.message : String(error));
  }
}

async function loadRest(entries: ManifestEntry[]): Promise<void> {
  for (const entry of entries) {
    try {
      await loadPlugin(entry);
    } catch (error) {
      log(`${entry.name} 装载失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function BootScreen({ status, message }: { status: HostState['status']; message?: string }) {
  return (
    <div className="ag-boot">
      <div className="ag-boot__mark">AgentGo</div>
      <div className="ag-boot__text">
        {status === 'failed' ? `界面装载失败：${message ?? '未知错误'}` : '正在装载界面…'}
      </div>
    </div>
  );
}

class Boundary extends Component<{ children: ReactNode }, { error?: Error }> {
  override state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  override render(): ReactNode {
    if (this.state.error) {
      return <BootScreen status="failed" message={this.state.error.message} />;
    }
    return this.props.children;
  }
}

function renderSlots(entries: SlotEntry[]): ReactNode {
  return entries.map((entry) => {
    const Contribution = entry.contribution as ComponentType;
    return <Contribution key={entry.id} />;
  });
}

function HostRoot() {
  const status = useStore(store, (state) => state.status);
  const message = useStore(store, (state) => state.message);
  const roots = useStore(store, (state) => state.slots['app.root'] ?? EMPTY);
  const gates = useStore(store, (state) => state.slots['app.gate'] ?? EMPTY);

  // 根组件还没装载（例如等待配对）时，先让门禁接管整个界面
  if (roots.length === 0 && gates.length > 0) {
    return <div className="ag-root">{renderSlots(gates)}</div>;
  }
  if (roots.length === 0) return <BootScreen status={status} message={message} />;
  return <div className="ag-root">{renderSlots(roots)}</div>;
}

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <Boundary>
      <HostRoot />
    </Boundary>,
  );
  void boot();
}
