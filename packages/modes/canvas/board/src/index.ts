import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Bus } from '@agentgo/contract-bus';
import type { Board, CanvasBoard, CanvasLink, CanvasNode, LinkInput, NodeInput, NodePatch } from '@agentgo/contract-canvas';
import type { ApiHandler, CallContext } from '@agentgo/contract-protocol';
import type { Lease, SessionStore } from '@agentgo/contract-session';
import type { Store } from '@agentgo/contract-store';
import { newId } from '@agentgo/lib-ids';

const COLLECTION = 'canvas.boards';
const NODE_W = 200;
const NODE_H = 120;
const GAP = 40;
const COLUMNS = 4;

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/canvas-board',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'canvas.board',
    provides: ['board', 'api'],
    requires: ['@agentgo/store-jsonl', '@agentgo/bus', '@agentgo/session'],
    api: {
      methods: [
        {
          name: 'canvas.board.get',
          description: '会话画布：节点、连线与位置',
          params: { sessionId: 'string' },
          returns: { board: 'Board' },
        },
        {
          name: 'canvas.board.move',
          description: '拖动节点到新位置（需要控制端）',
          params: { sessionId: 'string', nodeId: 'string', x: 'number', y: 'number' },
        },
        {
          name: 'canvas.board.clear',
          description: '清空画布（需要控制端）',
          params: { sessionId: 'string' },
        },
      ],
      events: [{ topic: 'canvas.board.updated', description: '画布内容变化' }],
    },
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');
    const sessions = use<SessionStore>('session', 'session');
    const store = use<Store>('store', 'store');
    const bus = use<Bus>('bus', 'bus');

    /** 同一会话的写入串行化，避免并行工具调用互相覆盖 */
    const chains = new Map<string, Promise<unknown>>();
    const serialize = <T>(sessionId: string, task: () => Promise<T>): Promise<T> => {
      const previous = chains.get(sessionId) ?? Promise.resolve();
      const next = previous.then(task, task);
      const tail = next.then(
        () => undefined,
        () => undefined,
      );
      chains.set(sessionId, tail);
      void tail.then(() => {
        if (chains.get(sessionId) === tail) chains.delete(sessionId);
      });
      return next;
    };

    const load = async (sessionId: string): Promise<Board> => {
      const board = await store.get<Board>(COLLECTION, sessionId);
      return board ?? { sessionId, version: 0, nodes: [], links: [], updatedAt: Date.now() };
    };

    const mutate = <T>(sessionId: string, apply: (board: Board) => T): Promise<T> =>
      serialize(sessionId, async () => {
        const board = await load(sessionId);
        const result = apply(board);
        board.version += 1;
        board.updatedAt = Date.now();
        await store.put(COLLECTION, sessionId, board);
        bus.publish('canvas.board', 'canvas.board.updated', {
          sessionId,
          version: board.version,
          nodeCount: board.nodes.length,
          linkCount: board.links.length,
        });
        return result;
      });

    const nodeOf = (board: Board, nodeId: string): CanvasNode => {
      const node = board.nodes.find((entry) => entry.id === nodeId);
      if (!node) throw fail('canvas.board.node_not_found', `节点不存在: ${nodeId}`);
      return node;
    };

    const board: CanvasBoard = {
      id: 'canvas.board',

      get: load,

      addNode(sessionId: string, input: NodeInput): Promise<CanvasNode> {
        return mutate(sessionId, (current) => {
          const index = current.nodes.length;
          const now = Date.now();
          const node: CanvasNode = {
            id: newId('nd'),
            type: input.type ?? 'card',
            text: input.text,
            x: input.x ?? (index % COLUMNS) * (NODE_W + GAP),
            y: input.y ?? Math.floor(index / COLUMNS) * (NODE_H + GAP),
            ...(input.w === undefined ? {} : { w: input.w }),
            ...(input.h === undefined ? {} : { h: input.h }),
            ...(input.color === undefined ? {} : { color: input.color }),
            createdAt: now,
            updatedAt: now,
          };
          current.nodes.push(node);
          return node;
        });
      },

      updateNode(sessionId: string, nodeId: string, patch: NodePatch): Promise<CanvasNode> {
        return mutate(sessionId, (current) => {
          const node = nodeOf(current, nodeId);
          if (patch.text !== undefined) node.text = patch.text;
          if (patch.type !== undefined) node.type = patch.type;
          if (patch.color !== undefined) node.color = patch.color;
          if (patch.w !== undefined) node.w = patch.w;
          if (patch.h !== undefined) node.h = patch.h;
          node.updatedAt = Date.now();
          return node;
        });
      },

      moveNode(sessionId: string, nodeId: string, x: number, y: number): Promise<CanvasNode> {
        return mutate(sessionId, (current) => {
          const node = nodeOf(current, nodeId);
          node.x = x;
          node.y = y;
          node.updatedAt = Date.now();
          return node;
        });
      },

      removeNode(sessionId: string, nodeId: string): Promise<{ removed: string; links: string[] }> {
        return mutate(sessionId, (current) => {
          nodeOf(current, nodeId);
          current.nodes = current.nodes.filter((node) => node.id !== nodeId);
          const dropped = current.links.filter((link) => link.from === nodeId || link.to === nodeId);
          current.links = current.links.filter((link) => link.from !== nodeId && link.to !== nodeId);
          return { removed: nodeId, links: dropped.map((link) => link.id) };
        });
      },

      addLink(sessionId: string, input: LinkInput): Promise<CanvasLink> {
        return mutate(sessionId, (current) => {
          if (input.from === input.to) throw fail('canvas.board.self_link', '不能把节点连到自己');
          nodeOf(current, input.from);
          nodeOf(current, input.to);
          if (current.links.some((link) => link.from === input.from && link.to === input.to)) {
            throw fail('canvas.board.duplicate_link', `这两个节点已经连过了: ${input.from} → ${input.to}`);
          }
          const link: CanvasLink = {
            id: newId('lk'),
            from: input.from,
            to: input.to,
            ...(input.label === undefined ? {} : { label: input.label }),
          };
          current.links.push(link);
          return link;
        });
      },

      removeLink(sessionId: string, linkId: string): Promise<CanvasLink> {
        return mutate(sessionId, (current) => {
          const link = current.links.find((entry) => entry.id === linkId);
          if (!link) throw fail('canvas.board.link_not_found', `连线不存在: ${linkId}`);
          current.links = current.links.filter((entry) => entry.id !== linkId);
          return link;
        });
      },

      clear(sessionId: string): Promise<Board> {
        return mutate(sessionId, (current) => {
          current.nodes = [];
          current.links = [];
          return current;
        });
      },
    };

    register<CanvasBoard>('board', 'canvas.board', board);

    const requireSession = async (sessionId: string): Promise<void> => {
      if (!(await sessions.get(sessionId))) throw fail('session.not_found', `会话不存在: ${sessionId}`);
    };

    const assertLease = (sessionId: string, ctx: CallContext): void => {
      registry.get<Lease>('lease', 'session.lease')?.assert(sessionId, ctx.connectionId);
    };

    register<ApiHandler>('api', 'canvas.board.get', async (params) => {
      const sessionId = requireString(params, 'sessionId');
      await requireSession(sessionId);
      return { board: await board.get(sessionId) };
    });

    register<ApiHandler>('api', 'canvas.board.move', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      const nodeId = requireString(params, 'nodeId');
      const x = requireNumber(params, 'x');
      const y = requireNumber(params, 'y');
      await requireSession(sessionId);
      assertLease(sessionId, ctx);
      return { node: await board.moveNode(sessionId, nodeId, x, y) };
    });

    register<ApiHandler>('api', 'canvas.board.clear', async (params, ctx) => {
      const sessionId = requireString(params, 'sessionId');
      await requireSession(sessionId);
      assertLease(sessionId, ctx);
      return { board: await board.clear(sessionId) };
    });

    log('画板就绪：节点、连线、位置与持久化');
  },
};

function requireString(params: unknown, field: string): string {
  if (!isRecord(params) || typeof params[field] !== 'string') {
    throw fail('kernel.bad_request', `params.${field} 必须是字符串`);
  }
  return params[field] as string;
}

function requireNumber(params: unknown, field: string): number {
  if (!isRecord(params) || typeof params[field] !== 'number' || Number.isNaN(params[field] as number)) {
    throw fail('kernel.bad_request', `params.${field} 必须是数字`);
  }
  return params[field] as number;
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
