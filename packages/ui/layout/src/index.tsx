import type { ReactNode } from 'react';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import type { KernelService } from '@agentgo/ui-connection';
import {
  Button,
  Spinner,
  cx,
  type HeaderActionContribution,
  type RouteContribution,
  type SlotEntry,
  type SlotReader,
} from '@agentgo/ui-kit';
import type { RouterService } from '@agentgo/ui-router';
import type { StateService } from '@agentgo/ui-state';
import styles from './layout.module.css';

let host: SlotReader;
let kernel: KernelService;
let router: RouterService;
let state: StateService;

function renderComponents(entries: SlotEntry[]): ReactNode {
  return entries.map((entry) => {
    const Contribution = entry.contribution as () => ReactNode;
    return <Contribution key={entry.id} />;
  });
}

function pickRoute(entries: SlotEntry[], path: string): RouteContribution | undefined {
  const routes = entries.map((entry) => entry.contribution as RouteContribution);
  return routes.find((route) => route.path === path) ?? routes.find((route) => route.path === '*');
}

function Notices() {
  const notices = state.use((snapshot) => snapshot.notices);
  if (notices.length === 0) return null;
  return (
    <div className={styles.notices}>
      {notices.map((notice) => (
        <button
          key={notice.id}
          type="button"
          className={cx(styles.notice, styles[notice.tone])}
          onClick={() => state.get().dismissNotice(notice.id)}
          title="点击关闭"
        >
          {notice.text}
        </button>
      ))}
    </div>
  );
}

function Connecting({ status }: { status: string }) {
  const error = kernel.error;
  return (
    <div className={styles.connecting}>
      <div className={styles.mark}>AgentGo</div>
      <div className={styles.connectingRow}>
        {status === 'connecting' ? <Spinner /> : null}
        <span>
          {status === 'connecting' ? '正在连接内核…' : status === 'offline' ? '内核连接已断开' : '连接失败'}
        </span>
      </div>
      {error ? <div className={styles.connectingError}>{error}</div> : null}
      {status !== 'connecting' ? (
        <Button variant="primary" onClick={() => void kernel.connect()}>
          重新连接
        </Button>
      ) : null}
    </div>
  );
}

function Shell() {
  const path = router.usePath();
  const routes = host.useSlots('route');
  const headerRegion = host.useSlots('region.header');
  const siderRegion = host.useSlots('region.sider');
  const composerRegion = host.useSlots('region.composer');
  const approvalRegion = host.useSlots('region.approval');
  const actions = host
    .useSlots('header.action')
    .map((entry) => entry.contribution as HeaderActionContribution)
    .sort((a, b) => (a.order ?? 50) - (b.order ?? 50));

  const route = pickRoute(routes, path);
  const RouteComponent = route?.component;

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.brand}>
          <span className={styles.mark}>AgentGo</span>
        </div>
        <div className={styles.headerSlot}>{renderComponents(headerRegion)}</div>
        <div className={styles.actions}>
          {actions.map((action, index) => (
            <action.component key={index} />
          ))}
        </div>
      </header>
      <div className={styles.body}>
        <aside className={styles.sider}>{renderComponents(siderRegion)}</aside>
        <main className={styles.main}>
          <div className={styles.route} key={path}>
            {RouteComponent ? (
              <RouteComponent />
            ) : (
              <div className={styles.missing}>没有匹配的路由：{path}</div>
            )}
          </div>
          <div className={styles.approval}>{renderComponents(approvalRegion)}</div>
          {route?.chrome === 'chat' ? (
            <div className={styles.composer}>{renderComponents(composerRegion)}</div>
          ) : null}
        </main>
      </div>
      <Notices />
    </div>
  );
}

function App() {
  const status = kernel.useStatus();
  const gates = host.useSlots('app.gate');

  if (status !== 'ready') {
    return (
      <div className={styles.gate}>
        {gates.length > 0 ? renderComponents(gates) : <Connecting status={status} />}
      </div>
    );
  }
  return <Shell />;
}

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-layout',
    version: '0.0.2',
    uiApi: '^1.0.0',
    slots: ['app.root'],
  },
  activate(ctx: UiHostContext) {
    host = ctx.use<SlotReader>('host');
    kernel = ctx.use<KernelService>('kernel');
    router = ctx.use<RouterService>('router');
    state = ctx.use<StateService>('state');
    ctx.register('app.root', 'layout', App);
    ctx.log('外壳就绪');
  },
};
