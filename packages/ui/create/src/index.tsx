import { useCallback, useEffect, useState } from 'react';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import type { KernelService } from '@agentgo/ui-connection';
import {
  Badge,
  Button,
  Empty,
  Field,
  Input,
  Panel,
  Row,
  Spinner,
  Stack,
  Textarea,
  cx,
  formatTime,
  shortId,
  type RouteContribution,
} from '@agentgo/ui-kit';
import type { StateService } from '@agentgo/ui-state';
import styles from './create.module.css';

interface WorkspaceInfo {
  workspace: string;
  exists: boolean;
  entries: string[];
}

interface Checkpoint {
  id: string;
  sessionId: string;
  label: string;
  createdAt: number;
  changeSetIds: string[];
}

interface Artifact {
  id: string;
  sessionId: string;
  kind: 'file' | 'snippet';
  title: string;
  path?: string;
  language?: string;
  changeSetId?: string;
  changeKind?: string;
  tool?: string;
  additions?: number;
  deletions?: number;
  createdAt: number;
}

interface Preview {
  artifactId: string;
  kind: string;
  content: string;
  truncated?: boolean;
  missing?: boolean;
  binary?: boolean;
}

const TOPICS = new Set([
  'create.workspace.changed',
  'create.checkpoints.restored',
  'create.artifacts.pinned',
  'create.artifacts.unpinned',
  'changes.created',
  'changes.reverted',
]);

let kernel: KernelService;
let state: StateService;

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function WorkspacePanel({
  info,
  leaseHeld,
  onDone,
  onError,
}: {
  info?: WorkspaceInfo;
  leaseHeld: boolean;
  onDone(): void;
  onError(message: string): void;
}) {
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (method: 'set' | 'init'): Promise<void> => {
    setBusy(true);
    try {
      await kernel.call('create.workspace', method, { sessionId: state.get().sessionId, path });
      setPath('');
      onDone();
    } catch (error) {
      onError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="工作区">
      <Stack>
        <div className={styles.path}>{info?.workspace ?? '（未选择会话）'}</div>
        {info && !info.exists ? <Badge tone="warn">目录不存在</Badge> : null}
        {info?.entries.length ? (
          <div className={styles.entries}>
            {info.entries.map((entry) => (
              <span key={entry} className={styles.entry}>
                {entry}
              </span>
            ))}
          </div>
        ) : (
          <div className={styles.hint}>（目录是空的）</div>
        )}
        <Field label="切换到（绝对路径）" hint="只允许本机操作；切换后工具的读写范围跟着变">
          <Input
            value={path}
            placeholder="/path/to/project"
            disabled={!leaseHeld || busy}
            onChange={(event) => setPath(event.target.value)}
          />
        </Field>
        <Row>
          <Button size="sm" busy={busy} disabled={!leaseHeld || path.trim() === ''} onClick={() => void run('set')}>
            切换
          </Button>
          <Button
            size="sm"
            variant="ghost"
            busy={busy}
            disabled={!leaseHeld || path.trim() === ''}
            onClick={() => void run('init')}
          >
            没有就建一个
          </Button>
        </Row>
      </Stack>
    </Panel>
  );
}

function CheckpointPanel({
  checkpoints,
  leaseHeld,
  onDone,
  onError,
}: {
  checkpoints: Checkpoint[];
  leaseHeld: boolean;
  onDone(): void;
  onError(message: string): void;
}) {
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState<string>();

  const create = async (): Promise<void> => {
    setBusy('create');
    try {
      await kernel.call('create.checkpoints', 'create', { sessionId: state.get().sessionId, label });
      setLabel('');
      onDone();
    } catch (error) {
      onError(messageOf(error));
    } finally {
      setBusy(undefined);
    }
  };

  const restore = async (checkpointId: string): Promise<void> => {
    setBusy(checkpointId);
    try {
      await kernel.call('create.checkpoints', 'restore', { checkpointId });
      onDone();
    } catch (error) {
      onError(messageOf(error));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <Panel title="检查点">
      <Stack>
        <Row>
          <Input
            value={label}
            placeholder="检查点名字，缺省按序号"
            disabled={!leaseHeld}
            onChange={(event) => setLabel(event.target.value)}
          />
          <Button size="sm" busy={busy === 'create'} disabled={!leaseHeld} onClick={() => void create()}>
            留一个
          </Button>
        </Row>
        {checkpoints.length === 0 ? (
          <div className={styles.hint}>还没有检查点。留点之后产生的变更可以整批撤销。</div>
        ) : (
          <ul className={styles.list}>
            {checkpoints.map((checkpoint) => (
              <li key={checkpoint.id} className={styles.row}>
                <span className={styles.rowMain}>
                  <span className={styles.rowTitle}>{checkpoint.label}</span>
                  <span className={styles.rowMeta}>
                    {shortId(checkpoint.id)} · {formatTime(checkpoint.createdAt)} · 当时已有{' '}
                    {checkpoint.changeSetIds.length} 个变更集
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="danger"
                  busy={busy === checkpoint.id}
                  disabled={!leaseHeld}
                  onClick={() => void restore(checkpoint.id)}
                >
                  回滚到这里
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Stack>
    </Panel>
  );
}

function ArtifactPanel({
  artifacts,
  preview,
  leaseHeld,
  onPreview,
  onDone,
  onError,
}: {
  artifacts: Artifact[];
  preview?: Preview;
  leaseHeld: boolean;
  onPreview(artifactId: string): void;
  onDone(): void;
  onError(message: string): void;
}) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState<string>();

  const pin = async (): Promise<void> => {
    setBusy('pin');
    try {
      await kernel.call('create.artifacts', 'pin', { sessionId: state.get().sessionId, title, content });
      setTitle('');
      setContent('');
      onDone();
    } catch (error) {
      onError(messageOf(error));
    } finally {
      setBusy(undefined);
    }
  };

  const unpin = async (artifactId: string): Promise<void> => {
    setBusy(artifactId);
    try {
      await kernel.call('create.artifacts', 'unpin', { sessionId: state.get().sessionId, artifactId });
      onDone();
    } catch (error) {
      onError(messageOf(error));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <Panel title="产出物">
      <Stack>
        {artifacts.length === 0 ? (
          <Empty title="还没有产出物" hint="工具改动过的文件与收藏的代码片段会出现在这里。" />
        ) : (
          <ul className={styles.list}>
            {artifacts.map((artifact) => (
              <li key={artifact.id} className={cx(styles.row, preview?.artifactId === artifact.id && styles.rowActive)}>
                <button type="button" className={styles.rowMain} onClick={() => onPreview(artifact.id)}>
                  <span className={styles.rowTitle}>
                    {artifact.kind === 'file' ? artifact.path : artifact.title}
                  </span>
                  <span className={styles.rowMeta}>
                    {artifact.kind === 'file'
                      ? `${artifact.changeKind ?? '改动'} · +${artifact.additions ?? 0} -${artifact.deletions ?? 0} · ${artifact.tool ?? '未知来源'}`
                      : `片段 · ${artifact.language ?? 'text'} · ${formatTime(artifact.createdAt)}`}
                  </span>
                </button>
                {artifact.kind === 'snippet' ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    busy={busy === artifact.id}
                    disabled={!leaseHeld}
                    onClick={() => void unpin(artifact.id)}
                  >
                    取消收藏
                  </Button>
                ) : (
                  <Badge tone="neutral">{formatTime(artifact.createdAt)}</Badge>
                )}
              </li>
            ))}
          </ul>
        )}

        {preview ? (
          <pre className={styles.preview}>
            {preview.content}
            {preview.truncated ? '\n…[已截断]' : ''}
          </pre>
        ) : null}

        <Field label="收藏一段代码">
          <Input
            value={title}
            placeholder="标题"
            disabled={!leaseHeld}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Textarea
          value={content}
          rows={4}
          placeholder="贴一段想留下的代码或文字"
          disabled={!leaseHeld}
          onChange={(event) => setContent(event.target.value)}
        />
        <Row>
          <Button
            size="sm"
            busy={busy === 'pin'}
            disabled={!leaseHeld || title.trim() === '' || content === ''}
            onClick={() => void pin()}
          >
            收藏
          </Button>
        </Row>
      </Stack>
    </Panel>
  );
}

function CreatePage() {
  const sessionId = state.use((snapshot) => snapshot.sessionId);
  const leaseHeld = state.use((snapshot) => snapshot.leaseHeld);
  const [workspace, setWorkspace] = useState<WorkspaceInfo>();
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  const reload = useCallback(async (): Promise<void> => {
    if (!sessionId) return;
    setLoading(true);
    try {
      const [ws, cps, arts] = await Promise.all([
        kernel.call<WorkspaceInfo>('create.workspace', 'get', { sessionId }),
        kernel.call<{ checkpoints: Checkpoint[] }>('create.checkpoints', 'list', { sessionId }),
        kernel.call<{ artifacts: Artifact[] }>('create.artifacts', 'list', { sessionId }),
      ]);
      setWorkspace(ws);
      setCheckpoints(cps.checkpoints);
      setArtifacts(arts.artifacts);
      setError(undefined);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    setPreview(undefined);
    void reload();
  }, [reload]);

  useEffect(() => {
    return kernel.on('*', (event) => {
      if (!TOPICS.has(event.topic)) return;
      const data = event.data as { sessionId?: string; changeSet?: { sessionId?: string } };
      const owner = data.sessionId ?? data.changeSet?.sessionId;
      if (owner && owner !== sessionId) return;
      void reload();
    });
  }, [reload, sessionId]);

  const showPreview = async (artifactId: string): Promise<void> => {
    try {
      setPreview(await kernel.call<Preview>('create.artifacts', 'preview', { sessionId, artifactId }));
    } catch (cause) {
      setError(messageOf(cause));
    }
  };

  if (!sessionId) {
    return (
      <div className={styles.page}>
        <Empty title="先选一个会话" hint="创造模式的工作区、检查点与产出物都挂在会话上。" />
      </div>
    );
  }

  return (
    <div className={styles.page}>
      {error ? <div className={styles.error}>{error}</div> : null}
      <div className={styles.columns}>
        <div className={styles.column}>
          <WorkspacePanel
            info={workspace}
            leaseHeld={leaseHeld}
            onDone={() => void reload()}
            onError={(message) => setError(message)}
          />
          <CheckpointPanel
            checkpoints={checkpoints}
            leaseHeld={leaseHeld}
            onDone={() => void reload()}
            onError={(message) => setError(message)}
          />
        </div>
        <div className={styles.column}>
          {loading && artifacts.length === 0 ? <Spinner /> : null}
          <ArtifactPanel
            artifacts={artifacts}
            preview={preview}
            leaseHeld={leaseHeld}
            onPreview={(artifactId) => void showPreview(artifactId)}
            onDone={() => void reload()}
            onError={(message) => setError(message)}
          />
        </div>
      </div>
    </div>
  );
}

const route: RouteContribution = {
  path: '/create',
  component: CreatePage,
  nav: { label: '创造', order: 30 },
  chrome: 'plain',
};

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-create',
    version: '0.1.0',
    uiApi: '^1.0.0',
    requires: ['@agentgo/create-workspace', '@agentgo/create-artifacts', '@agentgo/create-checkpoints'],
    slots: ['route'],
  },
  activate(ctx: UiHostContext) {
    kernel = ctx.use<KernelService>('kernel');
    state = ctx.use<StateService>('state');
    ctx.register('route', 'create', route);
    ctx.log('创造面板就绪');
  },
};
