import { useCallback, useEffect, useRef, useState } from 'react';
import type { Board, CanvasNode, ExportFormat, ExportResult, LayoutAlgorithm } from '@agentgo/contract-canvas';
import type { UiHostContext, UiPlugin } from '@agentgo/contract-ui';
import type { KernelService } from '@agentgo/ui-connection';
import {
  Badge,
  Button,
  Empty,
  Panel,
  Row,
  Select,
  Spinner,
  Stack,
  cx,
  type RouteContribution,
} from '@agentgo/ui-kit';
import type { StateService } from '@agentgo/ui-state';
import styles from './canvas.module.css';

const NODE_W = 200;
const NODE_H = 120;
const PAD = 80;

const ALGORITHMS: { value: LayoutAlgorithm; label: string }[] = [
  { value: 'grid', label: '网格' },
  { value: 'tree', label: '自上而下' },
  { value: 'flow', label: '自左向右' },
];

const FORMATS: { value: ExportFormat; label: string }[] = [
  { value: 'svg', label: 'SVG' },
  { value: 'markdown', label: 'Markdown' },
  { value: 'json', label: 'JSON' },
  { value: 'mermaid', label: 'Mermaid' },
];

let kernel: KernelService;
let state: StateService;

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function CanvasPage() {
  const sessionId = state.use((snapshot) => snapshot.sessionId);
  const leaseHeld = state.use((snapshot) => snapshot.leaseHeld);
  const [board, setBoard] = useState<Board>();
  const [draft, setDraft] = useState<Record<string, { x: number; y: number }>>({});
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number }>();
  const [algorithm, setAlgorithm] = useState<LayoutAlgorithm>('grid');
  const [format, setFormat] = useState<ExportFormat>('svg');
  const [exported, setExported] = useState<ExportResult>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const surface = useRef<HTMLDivElement>(null);

  const reload = useCallback(async (): Promise<void> => {
    if (!sessionId) return;
    try {
      const result = await kernel.call<{ board: Board }>('canvas.board', 'get', { sessionId });
      setBoard(result.board);
      setDraft({});
      setError(undefined);
    } catch (cause) {
      setError(messageOf(cause));
    }
  }, [sessionId]);

  useEffect(() => {
    setExported(undefined);
    void reload();
  }, [reload]);

  useEffect(() => {
    return kernel.on('canvas.board.updated', (event) => {
      const data = event.data as { sessionId?: string };
      if (data.sessionId && data.sessionId !== sessionId) return;
      void reload();
    });
  }, [reload, sessionId]);

  const act = async (name: string, run: () => Promise<void>): Promise<void> => {
    setBusy(name);
    try {
      await run();
      await reload();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(undefined);
    }
  };

  if (!sessionId) {
    return (
      <div className={styles.page}>
        <Empty title="先选一个会话" hint="画板挂在会话上，助手用 canvas.add 之类的工具往里放节点。" />
      </div>
    );
  }

  const nodes = board?.nodes ?? [];
  const position = (node: CanvasNode): { x: number; y: number } => draft[node.id] ?? { x: node.x, y: node.y };
  const width = Math.max(720, ...nodes.map((node) => position(node).x + (node.w ?? NODE_W))) + PAD * 2;
  const height = Math.max(420, ...nodes.map((node) => position(node).y + (node.h ?? NODE_H))) + PAD * 2;
  const byId = new Map(nodes.map((node) => [node.id, node]));

  const commit = async (node: CanvasNode): Promise<void> => {
    const target = draft[node.id];
    setDrag(undefined);
    if (!target || (target.x === node.x && target.y === node.y)) return;
    await act(`move:${node.id}`, async () => {
      await kernel.call('canvas.board', 'move', { sessionId, nodeId: node.id, x: target.x, y: target.y });
    });
  };

  return (
    <div className={styles.page}>
      <div className={styles.toolbar}>
        <Badge tone="neutral">
          {nodes.length} 个节点 · {board?.links.length ?? 0} 条连线 · v{board?.version ?? 0}
        </Badge>
        <Row>
          <Select
            value={algorithm}
            disabled={!leaseHeld}
            onChange={(event) => setAlgorithm(event.target.value as LayoutAlgorithm)}
          >
            {ALGORITHMS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </Select>
          <Button
            size="sm"
            busy={busy === 'layout'}
            disabled={!leaseHeld || nodes.length === 0}
            onClick={() =>
              void act('layout', async () => {
                await kernel.call('canvas.layout', 'apply', { sessionId, algorithm });
              })
            }
          >
            整理
          </Button>
        </Row>
        <Row>
          <Select value={format} onChange={(event) => setFormat(event.target.value as ExportFormat)}>
            {FORMATS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </Select>
          <Button
            size="sm"
            busy={busy === 'export'}
            disabled={nodes.length === 0}
            onClick={() =>
              void act('export', async () => {
                setExported(await kernel.call<ExportResult>('canvas.export', 'render', { sessionId, format }));
              })
            }
          >
            导出
          </Button>
          <Button
            size="sm"
            variant="danger"
            busy={busy === 'clear'}
            disabled={!leaseHeld || nodes.length === 0}
            onClick={() =>
              void act('clear', async () => {
                await kernel.call('canvas.board', 'clear', { sessionId });
              })
            }
          >
            清空
          </Button>
        </Row>
      </div>

      {error ? <div className={styles.error}>{error}</div> : null}
      {!board ? <Spinner /> : null}

      <div className={styles.viewport}>
        <div className={styles.surface} ref={surface} style={{ width, height }}>
          <svg className={styles.links} width={width} height={height}>
            <defs>
              <marker
                id="canvas-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="8"
                markerHeight="8"
                orient="auto-start-reverse"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
              </marker>
            </defs>
            {(board?.links ?? []).map((link) => {
              const from = byId.get(link.from);
              const to = byId.get(link.to);
              if (!from || !to) return null;
              const a = position(from);
              const b = position(to);
              const x1 = a.x + (from.w ?? NODE_W) / 2;
              const y1 = a.y + (from.h ?? NODE_H) / 2;
              const x2 = b.x + (to.w ?? NODE_W) / 2;
              const y2 = b.y + (to.h ?? NODE_H) / 2;
              return (
                <g key={link.id}>
                  <line x1={x1} y1={y1} x2={x2} y2={y2} markerEnd="url(#canvas-arrow)" />
                  {link.label ? (
                    <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 6} textAnchor="middle">
                      {link.label}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </svg>

          {nodes.map((node) => {
            const at = position(node);
            return (
              <div
                key={node.id}
                className={cx(styles.node, drag?.id === node.id && styles.nodeDragging)}
                style={{
                  left: at.x,
                  top: at.y,
                  width: node.w ?? NODE_W,
                  height: node.h ?? NODE_H,
                  background: node.color ?? undefined,
                }}
                onPointerDown={(event) => {
                  if (!leaseHeld) return;
                  const rect = event.currentTarget.getBoundingClientRect();
                  event.currentTarget.setPointerCapture(event.pointerId);
                  setDrag({ id: node.id, dx: event.clientX - rect.left, dy: event.clientY - rect.top });
                }}
                onPointerMove={(event) => {
                  if (drag?.id !== node.id) return;
                  const rect = surface.current?.getBoundingClientRect();
                  if (!rect) return;
                  setDraft((current) => ({
                    ...current,
                    [node.id]: {
                      x: Math.round(event.clientX - rect.left - drag.dx),
                      y: Math.round(event.clientY - rect.top - drag.dy),
                    },
                  }));
                }}
                onPointerUp={(event) => {
                  if (drag?.id !== node.id) return;
                  event.currentTarget.releasePointerCapture(event.pointerId);
                  void commit(node);
                }}
              >
                <span className={styles.nodeType}>{node.type}</span>
                <span className={styles.nodeText}>{node.text}</span>
              </div>
            );
          })}
        </div>

        {board && nodes.length === 0 ? (
          <div className={styles.blank}>
            <Empty
              title="画板是空的"
              hint="让助手用 canvas.add 放节点、canvas.link 连线；这里可以拖动、整理和导出。"
            />
          </div>
        ) : null}
      </div>

      {exported ? (
        <Panel
          title={`导出 ${exported.filename}`}
          actions={
            <a
              className={styles.download}
              href={`data:text/plain;charset=utf-8,${encodeURIComponent(exported.content)}`}
              download={exported.filename}
            >
              下载
            </a>
          }
        >
          <Stack>
            <pre className={styles.export}>{exported.content}</pre>
          </Stack>
        </Panel>
      ) : null}
    </div>
  );
}

const route: RouteContribution = {
  path: '/canvas',
  component: CanvasPage,
  nav: { label: '画板', order: 50 },
  chrome: 'plain',
};

export const plugin: UiPlugin = {
  manifest: {
    name: '@agentgo/ui-canvas',
    version: '0.1.0',
    uiApi: '^1.0.0',
    requires: ['@agentgo/canvas-board', '@agentgo/canvas-layout', '@agentgo/canvas-export'],
    slots: ['route'],
  },
  activate(ctx: UiHostContext) {
    kernel = ctx.use<KernelService>('kernel');
    state = ctx.use<StateService>('state');
    ctx.register('route', 'canvas', route);
    ctx.log('画板就绪');
  },
};
