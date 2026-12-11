import { useState } from 'react';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import { Button, type I18nLike } from '@agentgo/ui-kit';
import type { StateService } from '@agentgo/ui-state';
import styles from './composer.module.css';

let state: StateService;
let i18n: I18nLike | undefined;

function t(key: string, fallback: string): string {
  return i18n?.t(key, fallback) ?? fallback;
}

function Composer() {
  const [text, setText] = useState('');
  const run = state.use((snapshot) => snapshot.run);
  const sessionId = state.use((snapshot) => snapshot.sessionId);
  const leaseHeld = state.use((snapshot) => snapshot.leaseHeld);

  const busy = run !== undefined;
  const disabled = !sessionId || !leaseHeld;

  const submit = (): void => {
    const value = text.trim();
    if (!value || disabled || busy) return;
    setText('');
    void state.get().send(value);
  };

  return (
    <div className={styles.composer}>
      <textarea
        className={styles.input}
        rows={3}
        value={text}
        placeholder={t('composer.placeholder', '说点什么…（Enter 发送，Shift+Enter 换行）')}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            submit();
          }
        }}
      />
      <div className={styles.bar}>
        {leaseHeld ? (
          <span className={styles.hint}>Enter 发送 · Shift+Enter 换行</span>
        ) : (
          <span className={styles.warn}>只读：其它控制端正在操作这个会话</span>
        )}
        {busy ? (
          <Button variant="danger" onClick={() => void state.get().cancel()}>
            {t('composer.stop', '停止')}
          </Button>
        ) : (
          <Button variant="primary" disabled={disabled || text.trim().length === 0} onClick={submit}>
            {t('composer.send', '发送')}
          </Button>
        )}
      </div>
    </div>
  );
}

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-composer',
    version: '0.0.2',
    uiApi: '^1.0.0',
    requires: ['@agentgo/agent-loop'],
    slots: ['region.composer'],
  },
  activate(ctx: UiHostContext) {
    state = ctx.use<StateService>('state');
    i18n = ctx.tryUse<I18nLike>('i18n');
    ctx.register('region.composer', 'composer', Composer);
    ctx.log('输入区就绪');
  },
};
