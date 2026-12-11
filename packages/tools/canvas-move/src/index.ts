import type { Plugin } from '@agentgo/core';
import type { CanvasBoard } from '@agentgo/contract-canvas';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-canvas-move',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'canvas.move',
    provides: ['tool'],
    requires: ['@agentgo/canvas-board'],
  },
  activate({ register, use, log }) {
    const board = use<CanvasBoard>('board', 'canvas.board');

    const tool: Tool = {
      name: 'canvas.move',
      description: '把画布上的节点移动到指定坐标',
      input: {
        type: 'object',
        properties: {
          nodeId: { type: 'string', description: '节点 id' },
          x: { type: 'number', description: '横坐标' },
          y: { type: 'number', description: '纵坐标' },
        },
        required: ['nodeId', 'x', 'y'],
        additionalProperties: false,
      },
      effects: ['edit'],
      preview: 'text',
      concurrency: 'exclusive',
      async run(input, ctx): Promise<ToolResult> {
        if (!isRecord(input) || typeof input.nodeId !== 'string') {
          return failure('canvas.move.bad_input', 'params.nodeId 必须是字符串');
        }
        if (typeof input.x !== 'number' || typeof input.y !== 'number') {
          return failure('canvas.move.bad_input', 'params.x 与 params.y 必须是数字');
        }
        if (!ctx.sessionId) return failure('canvas.move.no_session', '缺少会话上下文');

        try {
          const node = await board.moveNode(ctx.sessionId, input.nodeId, input.x, input.y);
          return { ok: true, output: `已把节点 ${node.id} 移到（${node.x}, ${node.y}）` };
        } catch (error) {
          return failure(codeOf(error), message(error));
        }
      },
    };

    register<Tool>('tool', 'canvas.move', tool);
    log('已注册工具 canvas.move');
  },
};

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function codeOf(error: unknown): string {
  return isRecord(error) && typeof error.code === 'string' ? error.code : 'canvas.move.failed';
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
