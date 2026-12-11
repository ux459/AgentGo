import { useEffect, useState } from 'react';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import {
  Button,
  Empty,
  cx,
  formatTime,
  type I18nLike,
  type RouteContribution,
  type SlotReader,
} from '@agentgo/ui-kit';
import type { RouterService } from '@agentgo/ui-router';
import type { StateService } from '@agentgo/ui-state';
import styles from './sider.module.css';

let host: SlotReader;
let router: RouterService;
let state: StateService;
let i18n: I18nLike | undefined;

function t(key: string, fallback: string): string {
  return i18n?.t(key, fallback) ?? fallback;
}

function Nav() {
  const path = router.usePath();
  const routes = host.useSlots('route');
  const items = routes
    .map((entry) => entry.contribution as RouteContribution)
    .filter((route) => route.nav !== undefined)
    .sort((a, b) => (a.nav?.order ?? 50) - (b.nav?.order ?? 50));

  if (items.length === 0) return null;
  return (
    <nav className={styles.nav}>
      {items.map((route) => (
        <button
          key={route.path}
          type="button"
          className={cx(styles.navItem, path === route.path && styles.navItemActive)}
          onClick={() => router.navigate(route.path)}
        >
          {t(`nav${route.path === '/' ? '.chat' : route.path.replace(/\//g, '.')}`, route.nav?.label ?? route.path)}
        </button>
      ))}
    </nav>
  );
}

function Sessions() {
  const sessions = state.use((snapshot) => snapshot.sessions);
  const sessionId = state.use((snapshot) => snapshot.sessionId);
  const [armed, setArmed] = useState<string>();

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(undefined), 3000);
    return () => clearTimeout(timer);
  }, [armed]);

  return (
    <section className={styles.sessions}>
      <header className={styles.head}>
        <span className={styles.title}>{t('sider.sessions', '会话')}</span>
        <Button size="sm" variant="ghost" onClick={() => void state.get().createSession()}>
          + {t('sider.new', '新建会话')}
        </Button>
      </header>
      {sessions.length === 0 ? (
        <Empty title={t('sider.empty', '还没有会话')} />
      ) : (
        <ul className={styles.list}>
          {sessions.map((session) => (
            <li key={session.id}>
              <div className={cx(styles.item, session.id === sessionId && styles.itemActive)}>
                <button
                  type="button"
                  className={styles.itemMain}
                  onClick={() => void state.get().selectSession(session.id)}
                >
                  <span className={styles.itemTitle}>{session.title}</span>
                  <span className={styles.itemMeta}>
                    {session.mode} · {formatTime(session.updatedAt)}
                  </span>
                </button>
                <button
                  type="button"
                  className={cx(styles.remove, armed === session.id && styles.removeArmed)}
                  title={t('sider.delete', '删除会话')}
                  onClick={() => {
                    if (armed === session.id) {
                      setArmed(undefined);
                      void state.get().deleteSession(session.id);
                    } else {
                      setArmed(session.id);
                    }
                  }}
                >
                  {armed === session.id ? '确认' : '×'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Sider() {
  return (
    <div className={styles.sider}>
      <Nav />
      <Sessions />
    </div>
  );
}

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-sider',
    version: '0.1.0',
    uiApi: '^1.0.0',
    slots: ['region.sider'],
  },
  activate(ctx: UiHostContext) {
    host = ctx.use<SlotReader>('host');
    router = ctx.use<RouterService>('router');
    state = ctx.use<StateService>('state');
    i18n = ctx.tryUse<I18nLike>('i18n');
    ctx.register('region.sider', 'sider', Sider);
    ctx.log('侧栏就绪');
  },
};
