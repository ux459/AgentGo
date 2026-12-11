import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Sandbox } from '@agentgo/contract-sandbox';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

const TIMEOUT_MS = 30_000;

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-git-status',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'git.status',
    provides: ['tool'],
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');

    const tool: Tool = {
      name: 'git.status',
      description: '查看工作区的 git 状态',
      input: { type: 'object', properties: {}, additionalProperties: false },
      effects: ['read'],
      preview: 'none',
      concurrency: 'safe',
      async run(_input, ctx): Promise<ToolResult> {
        const sandbox = registry.get<Sandbox>('sandbox', 'sandbox');
        if (!sandbox) return failure('git.status.sandbox_unavailable', '沙箱能力不可用，无法执行 git');

        const result = await sandbox.run(
          'git',
          ['-c', 'safe.directory=*', 'status', '--porcelain=v1', '--branch'],
          {
            workspace: ctx.workspace,
            writable: 'none',
            network: 'none',
            limits: { timeoutMs: TIMEOUT_MS },
          },
          { signal: ctx.signal },
        );

        if (result.exitCode !== 0) {
          return failure('git.status.failed', result.stderr.trim() || `git 退出码 ${result.exitCode}`);
        }
        return { ok: true, output: result.stdout.trim() || '工作区干净' };
      },
    };

    register<Tool>('tool', 'git.status', tool);
    log('已注册工具 git.status');
  },
};

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}
