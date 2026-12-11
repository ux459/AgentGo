import { spawn } from 'node:child_process';
import { platform } from 'node:os';
import type { Plugin } from '@agentgo/core';
import type { Sandbox, SandboxRun, SandboxSpec } from '@agentgo/contract-sandbox';

const UNSHARE = 'unshare';
const MAX_OUTPUT_BYTES = 256 * 1024;
const TRUNCATION_MARK = '\n…[输出已截断]';

/** 在新命名空间里准备环境后 exec 目标命令；变量由 env 传入，不走命令行 */
const SCRIPT = `
mount --make-rprivate / 2>/dev/null || true
if [ "$AGENTGO_RO" = "1" ]; then
  mount --bind "$AGENTGO_WS" "$AGENTGO_WS" || exit 126
  mount -o remount,ro,bind "$AGENTGO_WS" || exit 126
fi
cd "$AGENTGO_WS" || exit 126
if [ -n "$AGENTGO_ULIMIT_V" ]; then ulimit -v "$AGENTGO_ULIMIT_V" 2>/dev/null || true; fi
if [ -n "$AGENTGO_ULIMIT_T" ]; then ulimit -t "$AGENTGO_ULIMIT_T" 2>/dev/null || true; fi
if [ -n "$AGENTGO_ULIMIT_U" ]; then ulimit -u "$AGENTGO_ULIMIT_U" 2>/dev/null || true; fi
exec "$@"
`;

class LinuxSandbox implements Sandbox {
  readonly id = 'sandbox';
  readonly platforms = ['linux'];

  run(
    command: string,
    args: string[],
    spec: SandboxSpec,
    ctx: { signal: AbortSignal; onOutput?(chunk: { stream: 'stdout' | 'stderr'; text: string }): void },
  ): Promise<SandboxRun> {
    if (spec.writable === 'overlay') {
      return Promise.reject(fail('sandbox.overlay_unsupported', '私有写入层尚未实现（见 v0.2.0 工作区隔离）'));
    }
    if (spec.network === 'allowlist') {
      return Promise.reject(fail('sandbox.network_mode_unsupported', '主机白名单尚未实现，请用 none 或 full'));
    }

    const argv = [
      '--user',
      '--map-root-user',
      '--pid',
      '--fork',
      '--mount',
      ...(spec.network === 'none' ? ['--net'] : []),
      '--',
      'sh',
      '-c',
      SCRIPT,
      'sh',
      command,
      ...args,
    ];

    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      LANG: 'C.UTF-8',
      HOME: spec.workspace,
      AGENTGO_WS: spec.workspace,
      AGENTGO_RO: spec.writable === 'none' ? '1' : '0',
      AGENTGO_ULIMIT_V: spec.limits.memoryMb ? String(spec.limits.memoryMb * 1024) : '',
      AGENTGO_ULIMIT_T: spec.limits.cpuMs ? String(Math.ceil(spec.limits.cpuMs / 1000)) : '',
      AGENTGO_ULIMIT_U: spec.limits.processes ? String(spec.limits.processes) : '',
      ...spec.env,
    };

    return new Promise<SandboxRun>((resolve, reject) => {
      const child = spawn(UNSHARE, argv, {
        cwd: spec.workspace,
        env,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const stdout = new Output(ctx.onOutput, 'stdout');
      const stderr = new Output(ctx.onOutput, 'stderr');
      let timedOut = false;
      let settled = false;

      const kill = (): void => {
        if (child.pid === undefined) return;
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, spec.limits.timeoutMs);

      const onAbort = (): void => kill();
      ctx.signal.addEventListener('abort', onAbort, { once: true });

      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
      child.on('error', (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ctx.signal.removeEventListener('abort', onAbort);
        reject(fail('sandbox.spawn_failed', `沙箱启动失败: ${error.message}`));
      });
      child.on('close', (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ctx.signal.removeEventListener('abort', onAbort);
        resolve({
          exitCode: code ?? (signal ? 137 : 1),
          stdout: stdout.text(),
          stderr: stderr.text(),
          timedOut,
          truncated: stdout.truncated || stderr.truncated,
        });
      });
    });
  }
}

class Output {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  truncated = false;
  private readonly onOutput: ((chunk: { stream: 'stdout' | 'stderr'; text: string }) => void) | undefined;
  private readonly stream: 'stdout' | 'stderr';

  constructor(
    onOutput: ((chunk: { stream: 'stdout' | 'stderr'; text: string }) => void) | undefined,
    stream: 'stdout' | 'stderr',
  ) {
    this.onOutput = onOutput;
    this.stream = stream;
  }

  push(chunk: Buffer): void {
    this.onOutput?.({ stream: this.stream, text: chunk.toString('utf8') });
    if (this.size >= MAX_OUTPUT_BYTES) {
      this.truncated = true;
      return;
    }
    const room = MAX_OUTPUT_BYTES - this.size;
    if (chunk.length > room) {
      this.chunks.push(chunk.subarray(0, room));
      this.size = MAX_OUTPUT_BYTES;
      this.truncated = true;
      return;
    }
    this.chunks.push(chunk);
    this.size += chunk.length;
  }

  text(): string {
    const body = Buffer.concat(this.chunks).toString('utf8');
    return this.truncated ? `${body}${TRUNCATION_MARK}` : body;
  }
}

/** 探测 unshare 是否可用；不可用则不注册能力，依赖它的工具随之不可用 */
async function probe(): Promise<boolean> {
  if (platform() !== 'linux') return false;
  return new Promise<boolean>((resolve) => {
    const child = spawn(UNSHARE, ['--user', '--map-root-user', '--pid', '--fork', '--', 'true'], {
      stdio: 'ignore',
    });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/sandbox-linux',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'sandbox',
    provides: ['sandbox'],
  },
  async activate({ register, log }) {
    if (!(await probe())) {
      log('unshare 不可用或平台不是 Linux：未注册 sandbox，exec 类工具将不可用');
      return;
    }
    register<Sandbox>('sandbox', 'sandbox', new LinuxSandbox());
    log('沙箱就绪：user / pid / mount / net 命名空间，隔离进程环境变量');
  },
};

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}
