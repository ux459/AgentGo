import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Sandbox } from '@agentgo/contract-sandbox';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

const TIMEOUT_MS = 30_000;

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-git-diff',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'git.diff',
    provides: ['tool'],
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');

    const tool: Tool = {
      name: 'git.diff',
      description: '查看工作区差异，可限定已暂存内容或具体路径',
      input: {
        type: 'object',
        properties: {
          staged: { type: 'boolean', description: '只看已暂存的改动，缺省 false' },
          paths: { type: 'array', items: { type: 'string' }, description: '只看这些路径，缺省为全部' },
        },
        additionalProperties: false,
      },
      effects: ['read'],
      preview: 'none',
      concurrency: 'safe',
      paths(input: unknown): string[] {
        return isRecord(input) && Array.isArray(input.paths)
          ? input.paths.filter((path): path is string => typeof path === 'string')
          : [];
      },
      async run(input, ctx): Promise<ToolResult> {
        if (!isRecord(input)) return failure('git.diff.bad_input', 'params 必须是对象');
        const sandbox = registry.get<Sandbox>('sandbox', 'sandbox');
        if (!sandbox) return failure('git.diff.sandbox_unavailable', '沙箱能力不可用，无法执行 git');

        const paths = Array.isArray(input.paths)
          ? input.paths.filter((path): path is string => typeof path === 'string')
          : [];
        const args = ['-c', 'safe.directory=*', 'diff'];
        if (input.staged === true) args.push('--staged');
        if (paths.length > 0) args.push('--', ...paths);

        const result = await sandbox.run(
          'git',
          args,
          {
            workspace: ctx.workspace,
            writable: 'none',
            network: 'none',
            limits: { timeoutMs: TIMEOUT_MS },
          },
          { signal: ctx.signal },
        );

        if (result.exitCode !== 0) {
          return failure('git.diff.failed', result.stderr.trim() || `git 退出码 ${result.exitCode}`);
        }
        return { ok: true, output: result.stdout.trim() || '没有差异' };
      },
    };

    register<Tool>('tool', 'git.diff', tool);
    log('已注册工具 git.diff');
  },
};

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
