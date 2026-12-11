import type { Plugin } from '@agentgo/core';
import type { CanvasBoard, CanvasNodeType } from '@agentgo/contract-canvas';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

const TYPES: CanvasNodeType[] = ['text', 'card', 'group', 'image'];

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-canvas-update',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'canvas.update',
    provides: ['tool'],
    requires: ['@agentgo/canvas-board'],
  },
  activate({ register, use, log }) {
    const board = use<CanvasBoard>('board', 'canvas.board');

    const tool: Tool = {
      name: 'canvas.update',
      description: '修改画布上已有节点的内容、类型、颜色或尺寸',
      input: {
        type: 'object',
        properties: {
          nodeId: { type: 'string', description: '节点 id' },
          text: { type: 'string', description: '新的节点内容' },
          type: { type: 'string', enum: TYPES, description: '节点类型' },
          color: { type: 'string', description: '填充色，例如 #fff7ed' },
          w: { type: 'number', description: '宽度' },
          h: { type: 'number', description: '高度' },
        },
        required: ['nodeId'],
        additionalProperties: false,
      },
      effects: ['edit'],
      preview: 'text',
      concurrency: 'exclusive',
      async run(input, ctx): Promise<ToolResult> {
        if (!isRecord(input) || typeof input.nodeId !== 'string') {
          return failure('canvas.update.bad_input', 'params.nodeId 必须是字符串');
        }
        if (!ctx.sessionId) return failure('canvas.update.no_session', '缺少会话上下文');
        if (input.text !== undefined && typeof input.text !== 'string') {
          return failure('canvas.update.bad_input', 'params.text 必须是字符串');
        }
        if (input.type !== undefined && (typeof input.type !== 'string' || !TYPES.includes(input.type as CanvasNodeType))) {
          return failure('canvas.update.bad_input', `params.type 必须是 ${TYPES.join(' / ')}`);
        }
        if (input.color !== undefined && typeof input.color !== 'string') {
          return failure('canvas.update.bad_input', 'params.color 必须是字符串');
        }
        for (const field of ['w', 'h'] as const) {
          if (input[field] !== undefined && typeof input[field] !== 'number') {
            return failure('canvas.update.bad_input', `params.${field} 必须是数字`);
          }
        }
        if (input.text === undefined && input.type === undefined && input.color === undefined && input.w === undefined && input.h === undefined) {
          return failure('canvas.update.bad_input', '至少给一个要改的字段');
        }

        try {
          const node = await board.updateNode(ctx.sessionId, input.nodeId, {
            ...(input.text === undefined ? {} : { text: input.text }),
            ...(input.type === undefined ? {} : { type: input.type as CanvasNodeType }),
            ...(input.color === undefined ? {} : { color: input.color }),
            ...(input.w === undefined ? {} : { w: input.w as number }),
            ...(input.h === undefined ? {} : { h: input.h as number }),
          });
          return { ok: true, output: `已更新节点 ${node.id}：${node.text}` };
        } catch (error) {
          return failure(codeOf(error), message(error));
        }
      },
    };

    register<Tool>('tool', 'canvas.update', tool);
    log('已注册工具 canvas.update');
  },
};

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function codeOf(error: unknown): string {
  return isRecord(error) && typeof error.code === 'string' ? error.code : 'canvas.update.failed';
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
