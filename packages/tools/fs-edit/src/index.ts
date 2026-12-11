import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Plugin } from '@agentgo/core';
import type { Tool, ToolResult } from '@agentgo/contract-tool';
import { unifiedDiff } from '@agentgo/lib-text-diff';

interface EditInput {
  path: string;
  oldString: string;
  newString: string;
  replaceAll: boolean;
}

const tool: Tool = {
  name: 'fs.edit',
  description: '在文件里做精确替换；oldString 必须唯一，除非 replaceAll 为 true',
  input: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '文件路径，相对路径以工作区为基准' },
      oldString: { type: 'string', description: '被替换的原文，必须与文件内容逐字符一致' },
      newString: { type: 'string', description: '替换成的新文本' },
      replaceAll: { type: 'boolean', description: '替换全部出现，缺省 false' },
    },
    required: ['path', 'oldString', 'newString'],
    additionalProperties: false,
  },
  effects: ['edit'],
  preview: 'diff',
  concurrency: 'exclusive',
  paths(input: unknown): string[] {
    return isRecord(input) && typeof input.path === 'string' ? [input.path] : [];
  },
  async previewText(input: unknown, ctx: { workspace: string }): Promise<string> {
    const parsed = parse(input);
    if (!parsed) return '';
    const before = await readFile(resolve(ctx.workspace, parsed.path), 'utf8').catch(() => undefined);
    if (before === undefined) return `文件不存在：${parsed.path}`;
    const { output } = apply(before, parsed);
    return unifiedDiff(parsed.path, before, output) || '（内容没有变化）';
  },
  async run(input, ctx): Promise<ToolResult> {
    const parsed = parse(input);
    if (!parsed) {
      return failure('fs.edit.bad_input', 'params.path / oldString / newString 必须是字符串');
    }
    const target = resolve(ctx.workspace, parsed.path);
    const before = await readFile(target, 'utf8').catch(() => undefined);
    if (before === undefined) return failure('fs.edit.not_found', `文件不存在：${parsed.path}`);
    if (parsed.oldString === '') return failure('fs.edit.bad_input', 'oldString 不能为空');

    const { output, count } = apply(before, parsed);
    if (count === 0) return failure('fs.edit.no_match', 'oldString 在文件里没有出现');
    if (count > 1 && !parsed.replaceAll) {
      return failure('fs.edit.ambiguous', `oldString 出现了 ${count} 次，请补充上下文或用 replaceAll`);
    }

    try {
      await writeFile(target, output, 'utf8');
    } catch (error) {
      return failure('fs.edit.failed', error instanceof Error ? error.message : String(error));
    }
    return { ok: true, output: `已替换 ${count} 处：${parsed.path}`, artifacts: [{ kind: 'file', ref: parsed.path }] };
  },
};

function parse(input: unknown): EditInput | undefined {
  if (!isRecord(input)) return undefined;
  if (typeof input.path !== 'string' || typeof input.oldString !== 'string' || typeof input.newString !== 'string') {
    return undefined;
  }
  return {
    path: input.path,
    oldString: input.oldString,
    newString: input.newString,
    replaceAll: input.replaceAll === true,
  };
}

function apply(before: string, input: EditInput): { output: string; count: number } {
  const count = before.split(input.oldString).length - 1;
  const output = input.replaceAll
    ? before.split(input.oldString).join(input.newString)
    : before.replace(input.oldString, () => input.newString);
  return { output, count };
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-fs-edit',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'fs.edit',
    provides: ['tool'],
  },
  activate({ register, log }) {
    register<Tool>('tool', 'fs.edit', tool);
    log('已注册工具 fs.edit');
  },
};

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
