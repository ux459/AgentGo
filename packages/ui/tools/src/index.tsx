import { useState } from 'react';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import {
  Badge,
  Spinner,
  clip,
  cx,
  formatDuration,
  shortId,
  type ToolCallView,
  type ToolCardContribution,
} from '@agentgo/ui-kit';
import styles from './tools.module.css';

const SUMMARY_KEYS = ['path', 'file', 'command', 'url', 'pattern', 'query', 'prompt', 'todos'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function summarize(input: unknown): string {
  if (!isRecord(input)) return '';
  for (const key of SUMMARY_KEYS) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return clip(value.trim(), 80);
    if (Array.isArray(value) && value.every((entry) => typeof entry === 'string')) {
      return clip(value.join(' '), 80);
    }
  }
  return '';
}

function pretty(input: unknown): string {
  try {
    return JSON.stringify(input, null, 2) ?? '';
  } catch {
    return String(input);
  }
}

function ToolCard(view: ToolCallView) {
  const [open, setOpen] = useState(view.status === 'error');
  const summary = summarize(view.input);
  const tone = view.status === 'ok' ? 'ok' : view.status === 'error' ? 'danger' : view.status === 'running' ? 'info' : 'neutral';
  const label =
    view.status === 'ok' ? '完成' : view.status === 'error' ? '失败' : view.status === 'running' ? '执行中' : '等待';

  return (
    <div className={cx(styles.card, styles[view.status])}>
      <button type="button" className={styles.head} onClick={() => setOpen((value) => !value)}>
        {view.status === 'running' ? <Spinner /> : <span className={styles.dot} />}
        <span className={styles.name}>{view.name}</span>
        {summary ? <span className={styles.summary}>{summary}</span> : null}
        <span className={styles.spacer} />
        {view.changeIds?.map((id) => (
          <Badge key={id} tone="accent">
            变更 {shortId(id)}
          </Badge>
        ))}
        {view.durationMs === undefined ? null : <span className={styles.duration}>{formatDuration(view.durationMs)}</span>}
        <Badge tone={tone}>{label}</Badge>
        <span className={styles.toggle}>{open ? '收起' : '展开'}</span>
      </button>

      {view.progress ? <div className={styles.progress}>{view.progress}</div> : null}

      {open ? (
        <div className={styles.body}>
          <div className={styles.section}>
            <div className={styles.sectionTitle}>输入</div>
            <pre className={styles.pre}>{pretty(view.input)}</pre>
          </div>
          {view.output === undefined ? null : (
            <div className={styles.section}>
              <div className={styles.sectionTitle}>输出</div>
              <pre className={cx(styles.pre, view.status === 'error' && styles.preError)}>{view.output}</pre>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

const fallback: ToolCardContribution = {
  tool: '*',
  render: (view) => <ToolCard {...view} />,
};

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-tools',
    version: '0.1.0',
    uiApi: '^1.0.0',
    slots: ['message.tool'],
  },
  activate(ctx: UiHostContext) {
    ctx.register('message.tool', 'tools.fallback', fallback);
    ctx.log('工具卡片就绪');
  },
};
