import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import { Button, Row, type SettingsSectionContribution } from '@agentgo/ui-kit';
import { createStore, useStore } from 'zustand';
import styles from './i18n.module.css';

export interface I18nService {
  locale(): string;
  locales: Array<{ id: string; label: string }>;
  setLocale(locale: string): void;
  useLocale(): string;
  t(key: string, fallback?: string, params?: Record<string, string | number>): string;
}

const STORAGE_KEY = 'agentgo.locale';

const DICTIONARIES: Record<string, Record<string, string>> = {
  'zh-CN': {
    'nav.chat': '对话',
    'nav.changes': '变更',
    'nav.settings': '设置',
    'nav.pairing': '配对',
    'sider.sessions': '会话',
    'sider.new': '新建会话',
    'sider.empty': '还没有会话',
    'sider.delete': '删除会话',
    'messages.empty.title': '开始一段对话',
    'messages.empty.hint': '直接说要做什么，工具调用会在这里展开。',
    'composer.placeholder': '说点什么…（Enter 发送，Shift+Enter 换行）',
    'composer.send': '发送',
    'composer.stop': '停止',
    'approval.title': '需要你的确认',
    'approval.allowOnce': '允许一次',
    'approval.allowSession': '本会话允许',
    'approval.allowAlways': '始终允许',
    'approval.deny': '拒绝',
    'approval.answer': '回答',
  },
  'en-US': {
    'nav.chat': 'Chat',
    'nav.changes': 'Changes',
    'nav.settings': 'Settings',
    'nav.pairing': 'Pairing',
    'sider.sessions': 'Sessions',
    'sider.new': 'New session',
    'sider.empty': 'No sessions yet',
    'sider.delete': 'Delete session',
    'messages.empty.title': 'Start a conversation',
    'messages.empty.hint': 'Say what you need; tool calls unfold here.',
    'composer.placeholder': 'Say something… (Enter to send, Shift+Enter for a new line)',
    'composer.send': 'Send',
    'composer.stop': 'Stop',
    'approval.title': 'Needs your confirmation',
    'approval.allowOnce': 'Allow once',
    'approval.allowSession': 'Allow for session',
    'approval.allowAlways': 'Always allow',
    'approval.deny': 'Deny',
    'approval.answer': 'Answer',
  },
};

const LOCALES = [
  { id: 'zh-CN', label: '简体中文' },
  { id: 'en-US', label: 'English' },
];

function readLocale(): string {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && DICTIONARIES[stored]) return stored;
  } catch {
    /* 读不到就按浏览器语言 */
  }
  const language = navigator.language ?? 'zh-CN';
  return language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}

const store = createStore<{ locale: string }>(() => ({ locale: readLocale() }));

const service: I18nService = {
  locale: () => store.getState().locale,
  locales: LOCALES,
  setLocale(locale: string) {
    if (!DICTIONARIES[locale]) return;
    store.setState({ locale });
    document.documentElement.lang = locale;
    try {
      localStorage.setItem(STORAGE_KEY, locale);
    } catch {
      /* 存不了就只在本次会话生效 */
    }
  },
  useLocale: () => useStore(store, (state) => state.locale),
  t(key, fallback, params) {
    const dictionary = DICTIONARIES[store.getState().locale] ?? DICTIONARIES['zh-CN'];
    const template = dictionary?.[key] ?? fallback ?? key;
    if (!params) return template;
    return template.replace(/\{(\w+)\}/g, (match, name: string) =>
      params[name] === undefined ? match : String(params[name]),
    );
  },
};

function LanguageSection() {
  const locale = service.useLocale();
  return (
    <Row>
      <span>界面语言</span>
      <div className={styles.choices}>
        {LOCALES.map((entry) => (
          <Button
            key={entry.id}
            size="sm"
            variant={locale === entry.id ? 'primary' : 'default'}
            onClick={() => service.setLocale(entry.id)}
          >
            {entry.label}
          </Button>
        ))}
      </div>
    </Row>
  );
}

const section: SettingsSectionContribution = {
  id: 'i18n',
  title: '语言',
  order: 30,
  component: LanguageSection,
};

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-i18n',
    version: '0.0.2',
    uiApi: '^1.0.0',
    slots: ['settings.section'],
  },
  activate(ctx: UiHostContext) {
    document.documentElement.lang = store.getState().locale;
    ctx.provide('i18n', service);
    ctx.register('settings.section', 'i18n', section);
    ctx.log(`语言：${store.getState().locale}`);
  },
};
