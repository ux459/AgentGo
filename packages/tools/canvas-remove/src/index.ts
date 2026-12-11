import type { Plugin } from '@agentgo/core';
import type { CanvasBoard } from '@agentgo/contract-canvas';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-canvas-remove',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'canvas.remove',
    provides: ['tool'],
    requires: ['@agentgo/canvas-board'],
  },
  activate({ register, use, log }) {
    const board = use<CanvasBoard>('board', 'canvas.board');

    const tool: Tool = {
      name: 'canvas.remove',
      description: '删除画布上的一个节点，挂在它上面的连线一并删除',
      input: {
        type: 'object',
        properties: {
          nodeId: { type: 'string', description: '节点 id，形如 nd_xxx' },
        },
        required: ['nodeId'],
        additionalProperties: false,
      },
      effects: ['edit'],
      preview: 'text',
      concurrency: 'exclusive',
      async run(input, ctx): Promise<ToolResult> {
        if (!isRecord(input) || typeof input.nodeId !== 'string' || input.nodeId.trim() === '') {
          return failure('canvas.remove.bad_input', 'params.nodeId 必须是非空字符串');
        }
        if (!ctx.sessionId) return failure('canvas.remove.no_session', '缺少会话上下文');

        try {
          const { removed, links } = await board.removeNode(ctx.sessionId, input.nodeId.trim());
          const tail = links.length > 0 ? `，连带删除 ${links.length} 条连线` : '';
          return { ok: true, output: `已删除节点 ${removed}${tail}` };
        } catch (error) {
          return failure(codeOf(error), message(error));
        }
      },
    };

    register<Tool>('tool', 'canvas.remove', tool);
    log('已注册工具 canvas.remove');
  },
};

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function codeOf(error: unknown): string {
  return isRecord(error) && typeof error.code === 'string' ? error.code : 'canvas.remove.failed';
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
