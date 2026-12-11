import { useEffect, useState } from 'react';
import type { ChangeSet } from '@agentgo/contract-changes';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import type { KernelService } from '@agentgo/ui-connection';
import {
  Badge,
  Button,
  Empty,
  Spinner,
  cx,
  formatTime,
  shortId,
  type RouteContribution,
} from '@agentgo/ui-kit';
import type { StateService } from '@agentgo/ui-state';
import styles from './changes.module.css';

interface DiffFile {
  path: string;
  kind: string;
  additions: number;
  deletions: number;
  patch: string;
}

let kernel: KernelService;
let state: StateService;

function Patch({ patch }: { patch: string }) {
  return (
    <pre className={styles.patch}>
      {patch.split('\n').map((line, index) => {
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

function Detail({ changeSet }: { changeSet: ChangeSet }) {
  const [files, setFiles] = useState<DiffFile[]>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    kernel
      .call<{ files: DiffFile[] }>('changes', 'diff', { changeSetId: changeSet.id })
      .then((result) => {
        if (!cancelled) setFiles(result.files);
      })
      .catch(() => {
        if (!cancelled) setFiles([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [changeSet.id]);

  const revert = async (): Promise<void> => {
    setBusy(true);
    try {
      await state.get().revert(changeSet.id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={styles.detail}>
      <header className={styles.detailHead}>
        <div className={styles.detailTitle}>
          <span className={styles.mono}>{shortId(changeSet.id)}</span>
          {changeSet.tool ? <Badge tone="neutral">{changeSet.tool}</Badge> : null}
          {changeSet.reverts ? <Badge tone="warn">回滚 {shortId(changeSet.reverts)}</Badge> : null}
        </div>
        <Button variant="danger" size="sm" busy={busy} onClick={() => void revert()}>
          回滚这个变更集
        </Button>
      </header>

      {loading ? <Spinner /> : null}
      {files?.map((file) => (
        <article key={file.path} className={styles.file}>
          <header className={styles.fileHead}>
            <span className={styles.mono}>{file.path}</span>
            <Badge tone="neutral">{file.kind}</Badge>
            <span className={styles.stat}>
              <span className={styles.add}>+{file.additions}</span>{' '}
              <span className={styles.del}>-{file.deletions}</span>
            </span>
          </header>
          {file.patch ? <Patch patch={file.patch} /> : <div className={styles.emptyPatch}>（没有正文差异）</div>}
        </article>
      ))}
      {files && files.length === 0 && !loading ? <Empty title="没有可展示的差异" /> : null}
    </section>
  );
}

function ChangesPage() {
  const changes = state.use((snapshot) => snapshot.changes);
  const [selected, setSelected] = useState<string>();

  const ordered = [...changes].sort((a, b) => b.createdAt - a.createdAt);
  const current = ordered.find((entry) => entry.id === selected) ?? ordered[0];

  if (ordered.length === 0) {
    return (
      <div className={styles.page}>
        <Empty title="还没有变更" hint="工具改动文件后，变更集会出现在这里，可以逐个回滚。" />
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <aside className={styles.list}>
        {ordered.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={cx(styles.item, current?.id === entry.id && styles.itemActive)}
            onClick={() => setSelected(entry.id)}
          >
            <span className={styles.itemTitle}>
              {entry.files.length} 个文件 · {shortId(entry.id)}
            </span>
            <span className={styles.itemMeta}>
              {entry.tool ?? '未知来源'} · {formatTime(entry.createdAt)}
            </span>
          </button>
        ))}
      </aside>
      {current ? <Detail key={current.id} changeSet={current} /> : null}
    </div>
  );
}

const route: RouteContribution = {
  path: '/changes',
  component: ChangesPage,
  nav: { label: '变更', order: 20 },
};

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-changes',
    version: '0.0.2',
    uiApi: '^1.0.0',
    requires: ['@agentgo/changes-track'],
    slots: ['route'],
  },
  activate(ctx: UiHostContext) {
    kernel = ctx.use<KernelService>('kernel');
    state = ctx.use<StateService>('state');
    ctx.register('route', 'changes', route);
    ctx.log('变更面板就绪');
  },
};
