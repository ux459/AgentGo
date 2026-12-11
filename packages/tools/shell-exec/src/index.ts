import type { Plugin, PluginRegistry } from '@agentgo/core';
import type { Sandbox } from '@agentgo/contract-sandbox';
import type { Tool, ToolResult } from '@agentgo/contract-tool';

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-shell-exec',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'shell.exec',
    provides: ['tool'],
  },
  activate({ register, use, log }) {
    const registry = use<PluginRegistry>('registry', 'registry');

    const tool: Tool = {
      name: 'shell.exec',
      description: '在沙箱里运行命令；命令与参数分开传，需要管道时用 sh -c',
      input: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '可执行文件名，例如 ls、sh、node' },
          args: { type: 'array', items: { type: 'string' }, description: '参数列表，缺省为空' },
          timeoutMs: { type: 'number', description: '超时毫秒数，缺省 120000，上限 600000' },
          network: { type: 'string', enum: ['none', 'full'], description: '网络策略，缺省 none' },
          writable: { type: 'string', enum: ['workspace', 'none'], description: '工作区是否可写，缺省 workspace' },
        },
        required: ['command'],
        additionalProperties: false,
      },
      effects: ['exec'],
      preview: 'command',
      concurrency: 'exclusive',
      previewText(input: unknown): string {
        if (!isRecord(input) || typeof input.command !== 'string') return '';
        const args = Array.isArray(input.args) ? input.args.filter((arg): arg is string => typeof arg === 'string') : [];
        return `$ ${[input.command, ...args].map(quote).join(' ')}`;
      },
      async run(input, ctx): Promise<ToolResult> {
        if (!isRecord(input) || typeof input.command !== 'string' || input.command.trim() === '') {
          return failure('shell.exec.bad_input', 'params.command 必须是非空字符串');
        }
        const args = Array.isArray(input.args)
          ? input.args.filter((arg): arg is string => typeof arg === 'string')
          : [];
        if (Array.isArray(input.args) && args.length !== input.args.length) {
          return failure('shell.exec.bad_input', 'params.args 必须是字符串数组');
        }
        const timeoutMs =
          typeof input.timeoutMs === 'number'
            ? Math.max(1000, Math.min(MAX_TIMEOUT_MS, Math.floor(input.timeoutMs)))
            : DEFAULT_TIMEOUT_MS;
        const network = input.network === 'full' ? 'full' : 'none';
        const writable = input.writable === 'none' ? 'none' : 'workspace';

        const sandbox = registry.get<Sandbox>('sandbox', 'sandbox');
        if (!sandbox) return failure('shell.exec.sandbox_unavailable', '沙箱能力不可用，命令没有执行');

        const result = await sandbox.run(
          input.command,
          args,
          {
            workspace: ctx.workspace,
            writable,
            network,
            limits: { timeoutMs, memoryMb: 1024, processes: 64 },
          },
          {
            signal: ctx.signal,
            onOutput: (chunk) => ctx.emit({ message: chunk.text }),
          },
        );

        const output = [
          `exit=${result.exitCode}${result.timedOut ? '（超时）' : ''}`,
          '--- stdout ---',
          result.stdout.trimEnd(),
          '--- stderr ---',
          result.stderr.trimEnd(),
        ].join('\n');

        if (result.timedOut) return { ok: false, output, failure: { code: 'shell.exec.timeout', message: `超过 ${timeoutMs} 毫秒` } };
        if (result.exitCode !== 0) {
          return { ok: false, output, failure: { code: 'shell.exec.exit', message: `退出码 ${result.exitCode}` } };
        }
        return { ok: true, output };
      },
    };

    register<Tool>('tool', 'shell.exec', tool);
    log('已注册工具 shell.exec');
  },
};

function quote(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

function failure(code: string, message: string): ToolResult {
  return { ok: false, failure: { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
