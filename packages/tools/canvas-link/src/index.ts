import type { Plugin } from '@agentgo/core';
import type { CanvasBoard } from '@agentgo/contract-canvas';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-canvas-link',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'canvas.link',
    provides: ['tool'],
    requires: ['@agentgo/canvas-board'],
  },
  activate({ register, use, log }) {
    const board = use<CanvasBoard>('board', 'canvas.board');

    const tool: Tool = {
      name: 'canvas.link',
      description: '在画布上连线或断开连线；action 缺省为 add',
      input: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'remove'], description: 'add 建立连线，remove 断开连线' },
          from: { type: 'string', description: '起点节点 id（add 必填）' },
          to: { type: 'string', description: '终点节点 id（add 必填）' },
          label: { type: 'string', description: '连线上的文字（add 可选）' },
          linkId: { type: 'string', description: '连线 id，形如 lk_xxx（remove 必填）' },
        },
        required: [],
        additionalProperties: false,
      },
      effects: ['edit'],
      preview: 'text',
      concurrency: 'exclusive',
      async run(input, ctx): Promise<ToolResult> {
        if (!isRecord(input)) return failure('canvas.link.bad_input', '输入必须是对象');
        if (!ctx.sessionId) return failure('canvas.link.no_session', '缺少会话上下文');

        const action = input.action === undefined ? 'add' : input.action;
        if (action !== 'add' && action !== 'remove') {
          return failure('canvas.link.bad_input', 'params.action 必须是 add 或 remove');
        }

        try {
          if (action === 'add') {
            if (typeof input.from !== 'string' || input.from.trim() === '') {
              return failure('canvas.link.bad_input', 'params.from 必须是非空字符串');
            }
            if (typeof input.to !== 'string' || input.to.trim() === '') {
              return failure('canvas.link.bad_input', 'params.to 必须是非空字符串');
            }
            if (input.label !== undefined && typeof input.label !== 'string') {
              return failure('canvas.link.bad_input', 'params.label 必须是字符串');
            }
            const link = await board.addLink(ctx.sessionId, {
              from: input.from.trim(),
              to: input.to.trim(),
              ...(input.label === undefined ? {} : { label: input.label }),
            });
            const tail = link.label ? `（${link.label}）` : '';
            return { ok: true, output: `已连接 ${link.from} → ${link.to}${tail}，连线 ${link.id}` };
          }

          if (typeof input.linkId !== 'string' || input.linkId.trim() === '') {
            return failure('canvas.link.bad_input', 'params.linkId 必须是非空字符串');
          }
          const link = await board.removeLink(ctx.sessionId, input.linkId.trim());
          return { ok: true, output: `已断开连线 ${link.id}（${link.from} → ${link.to}）` };
        } catch (error) {
          return failure(codeOf(error), message(error));
        }
      },
    };

    register<Tool>('tool', 'canvas.link', tool);
    log('已注册工具 canvas.link');
  },
};

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function codeOf(error: unknown): string {
  return isRecord(error) && typeof error.code === 'string' ? error.code : 'canvas.link.failed';
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
