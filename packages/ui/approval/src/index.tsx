import { useState } from 'react';
import type { ApprovalRequest } from '@agentgo/contract-permission';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import {
  Badge,
  Button,
  Textarea,
  cx,
  formatTime,
  type ApprovalPreviewContribution,
  type I18nLike,
  type SlotReader,
} from '@agentgo/ui-kit';
import type { StateService } from '@agentgo/ui-state';
import styles from './approval.module.css';

let host: SlotReader;
let state: StateService;
let i18n: I18nLike | undefined;

function t(key: string, fallback: string): string {
  return i18n?.t(key, fallback) ?? fallback;
}

function DiffPreview({ content }: { content: string }) {
  const lines = content.split('\n');
  return (
    <pre className={styles.diff}>
      {lines.map((line, index) => {
        const kind = line.startsWith('+++') || line.startsWith('---')
          ? 'meta'
          : line.startsWith('+')
            ? 'add'
            : line.startsWith('-')
              ? 'del'
              : line.startsWith('@@')
                ? 'hunk'
                : 'plain';
        return (
          <span key={index} className={styles[kind]}>
            {line}
            {'\n'}
          </span>
        );
      })}
    </pre>
  );
}

const defaultPreviews: ApprovalPreviewContribution[] = [
  { kind: 'diff', render: ({ preview }) => <DiffPreview content={preview.content} /> },
  {
    kind: 'command',
    render: ({ preview }) => <pre className={styles.command}>{preview.content}</pre>,
  },
  { kind: 'text', render: ({ preview }) => <pre className={styles.text}>{preview.content}</pre> },
  { kind: 'none', render: () => null },
];

function ApprovalCard({
  request,
  previews,
}: {
  request: ApprovalRequest;
  previews: ApprovalPreviewContribution[];
}) {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState('');
  const renderer = previews.filter((entry) => entry.kind === request.preview.kind).pop();
  const riskTone = request.risk === 'high' ? 'danger' : request.risk === 'medium' ? 'warn' : 'info';

  const decide = async (decision: 'allow' | 'deny', scope: 'once' | 'session' | 'always', text?: string) => {
    setBusy(true);
    try {
      await state.get().resolveApproval(request.approvalId, { decision, scope, answer: text });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={styles.card}>
      <header className={styles.head}>
        <span className={styles.tool}>{request.tool}</span>
        {request.effects.map((effect) => (
          <Badge key={effect} tone="neutral">
            {effect}
          </Badge>
        ))}
        {request.risk ? <Badge tone={riskTone}>风险 {request.risk}</Badge> : null}
        <span className={styles.spacer} />
        <span className={styles.expire}>超时 {formatTime(request.expiresAt)}</span>
      </header>

      {renderer ? (
        <div className={styles.preview}>{renderer.render({ request, preview: request.preview })}</div>
      ) : null}

      {request.kind === 'question' ? (
        <div className={styles.question}>
          <Textarea
            rows={3}
            value={answer}
            placeholder="回答这个问题…"
            onChange={(event) => setAnswer(event.target.value)}
          />
          <div className={styles.actions}>
            <Button variant="ghost" busy={busy} onClick={() => void decide('deny', 'once')}>
              {t('approval.deny', '拒绝')}
            </Button>
            <Button
              variant="primary"
              busy={busy}
              disabled={answer.trim().length === 0}
              onClick={() => void decide('allow', 'once', answer.trim())}
            >
              {t('approval.answer', '回答')}
            </Button>
          </div>
        </div>
      ) : (
        <div className={styles.actions}>
          <Button variant="ghost" busy={busy} onClick={() => void decide('deny', 'once')}>
            {t('approval.deny', '拒绝')}
          </Button>
          <span className={styles.spacer} />
          <Button size="sm" busy={busy} onClick={() => void decide('allow', 'always')}>
            {t('approval.allowAlways', '始终允许')}
          </Button>
          <Button size="sm" busy={busy} onClick={() => void decide('allow', 'session')}>
            {t('approval.allowSession', '本会话允许')}
          </Button>
          <Button variant="primary" size="sm" busy={busy} onClick={() => void decide('allow', 'once')}>
            {t('approval.allowOnce', '允许一次')}
          </Button>
        </div>
      )}
    </section>
  );
}

function ApprovalPanel() {
  const approvals = state.use((snapshot) => snapshot.approvals);
  const previews = host
    .useSlots('approval.preview')
    .map((entry) => entry.contribution as ApprovalPreviewContribution);

  if (approvals.length === 0) return null;
  return (
    <div className={cx(styles.stack)}>
      <div className={styles.title}>{t('approval.title', '需要你的确认')}</div>
      {approvals.map((request) => (
        <ApprovalCard key={request.approvalId} request={request} previews={previews} />
      ))}
    </div>
  );
}

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-approval',
    version: '0.1.0',
    uiApi: '^1.0.0',
    requires: ['@agentgo/approval'],
    slots: ['region.approval', 'approval.preview'],
  },
  activate(ctx: UiHostContext) {
    host = ctx.use<SlotReader>('host');
    state = ctx.use<StateService>('state');
    i18n = ctx.tryUse<I18nLike>('i18n');
    for (const preview of defaultPreviews) {
      ctx.register('approval.preview', `approval.preview.${preview.kind}`, preview);
    }
    ctx.register('region.approval', 'approval', ApprovalPanel);
    ctx.log('审批面板就绪');
  },
};
