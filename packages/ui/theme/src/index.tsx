import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import { Button, Row, type SettingsSectionContribution } from '@agentgo/ui-kit';
import { createStore, useStore } from 'zustand';
import styles from './theme.module.css';

export type ThemeMode = 'light' | 'dark' | 'system';

export interface ThemeService {
  mode(): ThemeMode;
  resolved(): 'light' | 'dark';
  set(mode: ThemeMode): void;
  useMode(): ThemeMode;
}

const STORAGE_KEY = 'agentgo.theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');

function readMode(): ThemeMode {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system';
  } catch {
    return 'system';
  }
}

function resolve(mode: ThemeMode): 'light' | 'dark' {
  if (mode !== 'system') return mode;
  return media.matches ? 'dark' : 'light';
}

const store = createStore<{ mode: ThemeMode; resolved: 'light' | 'dark' }>(() => {
  const mode = readMode();
  return { mode, resolved: resolve(mode) };
});

function apply(mode: ThemeMode): void {
  const resolved = resolve(mode);
  document.documentElement.dataset.theme = resolved;
  store.setState({ mode, resolved });
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    /* 存不了就只在本次会话生效 */
  }
}

media.addEventListener('change', () => {
  if (store.getState().mode === 'system') apply('system');
});

const service: ThemeService = {
  mode: () => store.getState().mode,
  resolved: () => store.getState().resolved,
  set: apply,
  useMode: () => useStore(store, (state) => state.mode),
};

const LABELS: Record<ThemeMode, string> = { light: '浅色', dark: '深色', system: '跟随系统' };

function AppearanceSection() {
  const mode = service.useMode();
  return (
    <Row>
      <span>界面主题</span>
      <div className={styles.choices}>
        {(['light', 'dark', 'system'] as const).map((candidate) => (
          <Button
            key={candidate}
            size="sm"
            variant={mode === candidate ? 'primary' : 'default'}
            onClick={() => service.set(candidate)}
          >
            {LABELS[candidate]}
          </Button>
        ))}
      </div>
    </Row>
  );
}

const section: SettingsSectionContribution = {
  id: 'theme',
  title: '外观',
  order: 20,
  component: AppearanceSection,
};

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-theme',
    version: '0.1.0',
    uiApi: '^1.0.0',
    slots: ['settings.section'],
  },
  activate(ctx: UiHostContext) {
    apply(store.getState().mode);
    ctx.provide('theme', service);
    ctx.register('settings.section', 'theme', section);
    ctx.log(`主题：${store.getState().resolved}`);
  },
};
