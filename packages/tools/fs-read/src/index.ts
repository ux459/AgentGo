import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Plugin } from '@agentgo/core';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

const tool: Tool = {
  name: 'fs.read',
  description: '读取文本文件内容，可指定行范围',
  input: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件路径，相对路径以工作区为基准' },
      startLine: { type: 'number', description: '起始行，从 1 起，含' },
      endLine: { type: 'number', description: '结束行，含' },
    },
    required: ['path'],
    additionalProperties: false,
  },
  effects: ['read'],
  preview: 'none',
  concurrency: 'safe',
  paths(input: unknown): string[] {
    return isRecord(input) && typeof input.path === 'string' ? [input.path] : [];
  },
  async run(input, ctx): Promise<ToolResult> {
    if (!isRecord(input) || typeof input.path !== 'string') {
      return failure('fs.read.bad_input', 'params.path 必须是字符串');
    }
    const { startLine, endLine } = input;
    if ((startLine !== undefined && typeof startLine !== 'number') || (endLine !== undefined && typeof endLine !== 'number')) {
      return failure('fs.read.bad_input', 'params.startLine / params.endLine 必须是数字');
    }

    try {
      const text = await readFile(resolve(ctx.workspace, input.path), 'utf8');
      return { ok: true, output: sliceLines(text, startLine, endLine) };
    } catch (error) {
      return failure('fs.read.failed', error instanceof Error ? error.message : String(error));
    }
  },
};

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-fs-read',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'fs.read',
    provides: ['tool'],
  },
  activate({ register, log }) {
    register<Tool>('tool', 'fs.read', tool);
    log('已注册工具 fs.read');
  },
};

function sliceLines(text: string, startLine?: number, endLine?: number): string {
  if (startLine === undefined && endLine === undefined) return text;
  const lines = text.split('\n');
  const from = startLine === undefined ? 1 : Math.max(1, Math.floor(startLine));
  const to = endLine === undefined ? lines.length : Math.min(lines.length, Math.floor(endLine));
  return lines.slice(from - 1, to).join('\n');
}

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
