import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { Plugin } from '@agentgo/core';
import type { Tool, ToolResult } from '@agentgo/contract-tool';
import { unifiedDiff } from '@agentgo/lib-text-diff';

const tool: Tool = {
  name: 'fs.write',
  description: '新建或覆盖文件；会覆盖已有内容，局部修改请用 fs.edit',
  input: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件路径，相对路径以工作区为基准' },
      content: { type: 'string', description: '完整文件内容' },
    },
    required: ['path', 'content'],
    additionalProperties: false,
  },
  effects: ['edit'],
  preview: 'diff',
  concurrency: 'exclusive',
  paths(input: unknown): string[] {
    return isRecord(input) && typeof input.path === 'string' ? [input.path] : [];
  },
  async previewText(input: unknown, ctx: { workspace: string }): Promise<string> {
    if (!isRecord(input) || typeof input.path !== 'string' || typeof input.content !== 'string') return '';
    const before = await readFile(resolve(ctx.workspace, input.path), 'utf8').catch(() => '');
    return unifiedDiff(input.path, before, input.content) || '（内容没有变化）';
  },
  async run(input, ctx): Promise<ToolResult> {
    if (!isRecord(input) || typeof input.path !== 'string' || typeof input.content !== 'string') {
      return failure('fs.write.bad_input', 'params.path 与 params.content 必须是字符串');
    }
    const target = resolve(ctx.workspace, input.path);
    try {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, input.content, 'utf8');
    } catch (error) {
      return failure('fs.write.failed', error instanceof Error ? error.message : String(error));
    }
    const bytes = Buffer.byteLength(input.content, 'utf8');
    return { ok: true, output: `已写入 ${bytes} 字节：${input.path}`, artifacts: [{ kind: 'file', ref: input.path }] };
  },
};

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-fs-write',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'fs.write',
    provides: ['tool'],
  },
  activate({ register, log }) {
    register<Tool>('tool', 'fs.write', tool);
    log('已注册工具 fs.write');
  },
};

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
