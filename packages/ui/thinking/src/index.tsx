import { useState } from 'react';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import { Spinner, cx, type BlockContribution, type BlockRenderProps } from '@agentgo/ui-kit';
import styles from './thinking.module.css';

function ThinkingBlock({ block, live }: BlockRenderProps) {
  const [open, setOpen] = useState(false);
  if (block.type !== 'thinking') return null;

  const text = block.thinking;
  return (
    <div className={cx(styles.block, live && styles.live)}>
      <button type="button" className={styles.head} onClick={() => setOpen((value) => !value)}>
        {live ? <Spinner /> : <span className={styles.glyph}>◆</span>}
        <span className={styles.label}>{live ? '思考中' : '思考过程'}</span>
        <span className={styles.toggle}>{open ? '收起' : '展开'}</span>
      </button>
      {open ? <pre className={styles.body}>{text}</pre> : null}
    </div>
  );
}

const contribution: BlockContribution = {
  type: 'thinking',
  render: (props) => <ThinkingBlock {...props} />,
};

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-thinking',
    version: '0.0.2',
    uiApi: '^1.0.0',
    slots: ['message.block'],
  },
  activate(ctx: UiHostContext) {
    ctx.register('message.block', 'thinking', contribution);
    ctx.log('思考块渲染就绪');
  },
};
