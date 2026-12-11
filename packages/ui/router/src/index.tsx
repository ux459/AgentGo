import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import { createStore, useStore } from 'zustand';

export interface RouterService {
  path(): string;
  usePath(): string;
  navigate(path: string): void;
}

function readPath(): string {
  const hash = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash;
  return hash.split('?')[0] || '/';
}

const store = createStore<{ path: string }>(() => ({ path: readPath() }));

window.addEventListener('hashchange', () => store.setState({ path: readPath() }));

const service: RouterService = {
  path: () => store.getState().path,
  usePath: () => useStore(store, (state) => state.path),
  navigate(path: string) {
    location.hash = path.startsWith('/') ? path : `/${path}`;
  },
};

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-router',
    version: '0.0.2',
    uiApi: '^1.0.0',
  },
  activate(ctx: UiHostContext) {
    ctx.provide('router', service);
    if (!location.hash) {
      history.replaceState(null, '', `${location.pathname}${location.search}#/`);
      store.setState({ path: '/' });
    }
    ctx.log('哈希路由就绪');
  },
};
