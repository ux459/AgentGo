import type { Plugin } from '@agentgo/core';
import type { CanvasBoard, CanvasNodeType } from '@agentgo/contract-canvas';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

const TYPES: CanvasNodeType[] = ['text', 'card', 'group', 'image'];

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-canvas-add',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'canvas.add',
    provides: ['tool'],
    requires: ['@agentgo/canvas-board'],
  },
  activate({ register, use, log }) {
    const board = use<CanvasBoard>('board', 'canvas.board');

    const tool: Tool = {
      name: 'canvas.add',
      description: '在画布上添加一个节点；不给坐标时自动排在空位',
      input: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '节点内容，一句话只放一件事' },
          type: { type: 'string', enum: TYPES, description: '节点类型，缺省 card' },
          x: { type: 'number', description: '横坐标' },
          y: { type: 'number', description: '纵坐标' },
          color: { type: 'string', description: '填充色，例如 #fff7ed' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      effects: ['edit'],
      preview: 'text',
      concurrency: 'exclusive',
      async run(input, ctx): Promise<ToolResult> {
        if (!isRecord(input) || typeof input.text !== 'string' || input.text.trim() === '') {
          return failure('canvas.add.bad_input', 'params.text 必须是非空字符串');
        }
        if (!ctx.sessionId) return failure('canvas.add.no_session', '缺少会话上下文');
        if (input.type !== undefined && (typeof input.type !== 'string' || !TYPES.includes(input.type as CanvasNodeType))) {
          return failure('canvas.add.bad_input', `params.type 必须是 ${TYPES.join(' / ')}`);
        }
        for (const field of ['x', 'y'] as const) {
          if (input[field] !== undefined && typeof input[field] !== 'number') {
            return failure('canvas.add.bad_input', `params.${field} 必须是数字`);
          }
        }
        if (input.color !== undefined && typeof input.color !== 'string') {
          return failure('canvas.add.bad_input', 'params.color 必须是字符串');
        }

        try {
          const node = await board.addNode(ctx.sessionId, {
            text: input.text.trim(),
            ...(input.type === undefined ? {} : { type: input.type as CanvasNodeType }),
            ...(input.x === undefined ? {} : { x: input.x as number }),
            ...(input.y === undefined ? {} : { y: input.y as number }),
            ...(input.color === undefined ? {} : { color: input.color }),
          });
          return { ok: true, output: `已添加节点 ${node.id}（${node.x}, ${node.y}）：${node.text}` };
        } catch (error) {
          return failure(codeOf(error), message(error));
        }
      },
    };

    register<Tool>('tool', 'canvas.add', tool);
    log('已注册工具 canvas.add');
  },
};

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function codeOf(error: unknown): string {
  return isRecord(error) && typeof error.code === 'string' ? error.code : 'canvas.add.failed';
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
