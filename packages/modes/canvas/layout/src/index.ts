import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Bus } from '@agentgo/contract-bus';
import type { Board, CanvasBoard, CanvasNode, LayoutAlgorithm, LayoutResult } from '@agentgo/contract-canvas';
import type { ApiHandler, CallContext } from '@agentgo/contract-protocol';
import type { Lease, SessionStore } from '@agentgo/contract-session';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

const NODE_W = 200;
const NODE_H = 120;
const DEFAULT_GAP = 40;
const ALGORITHMS: LayoutAlgorithm[] = ['grid', 'tree', 'flow'];

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/canvas-layout',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'canvas.layout',
    provides: ['api', 'tool'],
    requires: ['@agentgo/canvas-board', '@agentgo/bus', '@agentgo/session'],
    api: {
      methods: [
        {
          name: 'canvas.layout.apply',
          description: '按算法重排画布节点（需要控制端）',
          params: { sessionId: 'string', algorithm: 'grid | tree | flow?', gap: 'number?' },
          returns: { algorithm: 'string', moved: 'number' },
        },
      ],
      events: [{ topic: 'canvas.layout.applied', description: '画布已重排' }],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const sessions = use<SessionStore>('session', 'session');
    const board = use<CanvasBoard>('board', 'canvas.board');
    const bus = use<Bus>('bus', 'bus');

    const apply = async (sessionId: string, algorithm: LayoutAlgorithm, gap: number): Promise<LayoutResult> => {
      const current = await board.get(sessionId);
      const next = positions(current, algorithm, gap);
      let moved = 0;
      for (const node of current.nodes) {
        const target = next.get(node.id);
        if (!target || (target.x === node.x && target.y === node.y)) continue;
        await board.moveNode(sessionId, node.id, target.x, target.y);
        moved += 1;
      }
      bus.publish('canvas.layout', 'canvas.layout.applied', { sessionId, algorithm, moved });
      return { algorithm, moved };
    };

    register<ApiHandler>('api', 'canvas.layout.apply', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      const algorithm = parseAlgorithm(isRecord(params) ? params.algorithm : undefined);
      const gap = parseGap(isRecord(params) ? params.gap : undefined);
      if (!(await sessions.get(sessionId))) throw fail('session.not_found', `会话不存在: ${sessionId}`);
      registry.get<Lease>('lease', 'session.lease')?.assert(sessionId, ctx.connectionId);
      return apply(sessionId, algorithm, gap);
    });

    const tool: Tool = {
      name: 'canvas.layout',
      description: '整理画布：grid 网格、tree 自上而下、flow 自左向右',
      input: {
        type: 'object',
        properties: {
          algorithm: { type: 'string', enum: ALGORITHMS, description: '布局算法，缺省 grid' },
          gap: { type: 'number', description: '节点间距，缺省 40' },
        },
        additionalProperties: false,
      },
      effects: ['edit'],
      preview: 'text',
      concurrency: 'exclusive',
      async run(input, ctx): Promise<ToolResult> {
        if (!ctx.sessionId) return failure('canvas.layout.no_session', '缺少会话上下文');
        const algorithm = parseAlgorithm(isRecord(input) ? input.algorithm : undefined);
        const gap = parseGap(isRecord(input) ? input.gap : undefined);
        const result = await apply(ctx.sessionId, algorithm, gap);
        return { ok: true, output: `已按 ${result.algorithm} 整理画布，移动 ${result.moved} 个节点` };
      },
    };

    register<Tool>('tool', 'canvas.layout', tool);
    log('画板布局就绪：grid / tree / flow');
  },
};

/** 每个节点的层深：有入边的节点排在它的上游之后；成环或不可达的部分放到最后一层 */
function depths(board: Board): Map<string, number> {
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const link of board.links) {
    incoming.set(link.to, (incoming.get(link.to) ?? 0) + 1);
    outgoing.set(link.from, [...(outgoing.get(link.from) ?? []), link.to]);
  }

  const depth = new Map<string, number>();
  let frontier = board.nodes.filter((node) => (incoming.get(node.id) ?? 0) === 0).map((node) => node.id);
  if (frontier.length === 0) frontier = board.nodes.map((node) => node.id);

  let level = 0;
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const id of frontier) {
      if (depth.has(id)) continue;
      depth.set(id, level);
      next.push(...(outgoing.get(id) ?? []));
    }
    frontier = next;
    level += 1;
  }

  for (const node of board.nodes) {
    if (!depth.has(node.id)) depth.set(node.id, level);
  }
  return depth;
}

function positions(board: Board, algorithm: LayoutAlgorithm, gap: number): Map<string, { x: number; y: number }> {
  const result = new Map<string, { x: number; y: number }>();
  const stepX = NODE_W + gap;
  const stepY = NODE_H + gap;

  if (algorithm === 'grid') {
    const columns = Math.max(1, Math.ceil(Math.sqrt(board.nodes.length)));
    board.nodes.forEach((node, index) => {
      result.set(node.id, { x: (index % columns) * stepX, y: Math.floor(index / columns) * stepY });
    });
    return result;
  }

  const depth = depths(board);
  const levels = new Map<number, CanvasNode[]>();
  for (const node of board.nodes) {
    const level = depth.get(node.id) ?? 0;
    levels.set(level, [...(levels.get(level) ?? []), node]);
  }

  for (const [level, nodes] of levels) {
    nodes.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    nodes.forEach((node, index) => {
      result.set(
        node.id,
        algorithm === 'tree' ? { x: index * stepX, y: level * stepY } : { x: level * stepX, y: index * stepY },
      );
    });
  }
  return result;
}

function parseAlgorithm(value: unknown): LayoutAlgorithm {
  if (value === undefined) return 'grid';
  if (typeof value !== 'string' || !ALGORITHMS.includes(value as LayoutAlgorithm)) {
    throw fail('kernel.bad_request', 'algorithm 必须是 grid / tree / flow');
  }
  return value as LayoutAlgorithm;
}

function parseGap(value: unknown): number {
  if (value === undefined) return DEFAULT_GAP;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 400) {
    throw fail('kernel.bad_request', 'gap 必须是 0 到 400 之间的数字');
  }
  return value;
}

function requireString(params: unknown, field: string): string {
  if (!isRecord(params) || typeof params[field] !== 'string') {
    throw fail('kernel.bad_request', `params.${field} 必须是字符串`);
  }
  return params[field] as string;
}

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
