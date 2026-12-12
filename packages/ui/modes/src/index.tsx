import { useEffect, useState } from 'react';
import type { Session } from '@agentgo/contract-session';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import type { KernelService } from '@agentgo/ui-connection';
import { Select, cx, type HeaderActionContribution } from '@agentgo/ui-kit';
import type { StateService } from '@agentgo/ui-state';
import styles from './modes.module.css';

const LABELS: Record<string, string> = {
  chat: '对话',
  create: '创造',
  educate: '教育',
  canvas: '画板',
};

let kernel: KernelService;
let state: StateService;

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function ModeSwitch() {
  const sessionId = state.use((snapshot) => snapshot.sessionId);
  const sessions = state.use((snapshot) => snapshot.sessions);
  const leaseHeld = state.use((snapshot) => snapshot.leaseHeld);
  const [modes, setModes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    kernel
      .call<{ kinds: Record<string, { id: string; plugin: string }[]> }>('kernel', 'capabilities')
      .then(({ kinds }) => {
        if (!cancelled) setModes((kinds.mode ?? []).map((entry) => entry.id).sort());
      })
      .catch(() => {
        if (!cancelled) setModes([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const current: Session | undefined = sessions.find((session) => session.id === sessionId);
  if (!current) return null;

  const change = async (mode: string): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      await kernel.call('session', 'update', { sessionId: current.id, mode });
      await state.get().refresh();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.switch}>
      <Select
        className={styles.select}
        aria-label="会话模式"
        value={current.mode}
        disabled={busy || !leaseHeld}
        title={leaseHeld ? '切换会话模式' : '需要控制端才能切换模式'}
        onChange={(event) => void change(event.target.value)}
      >
        {modes.map((id) => (
          <option key={id} value={id}>
            {LABELS[id] ?? id}
          </option>
        ))}
      </Select>
      {error ? (
        <span className={cx(styles.error)} title={error}>
          切换失败
        </span>
      ) : null}
    </div>
  );
}

const action: HeaderActionContribution = { order: 10, component: ModeSwitch };

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-modes',
    version: '0.1.0',
    uiApi: '^1.0.0',
    requires: ['@agentgo/session'],
    slots: ['header.action'],
  },
  activate(ctx: UiHostContext) {
    kernel = ctx.use<KernelService>('kernel');
    state = ctx.use<StateService>('state');
    ctx.register('header.action', 'modes', action);
    ctx.log('模式切换就绪');
  },
};
