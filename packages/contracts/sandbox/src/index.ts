export interface SandboxSpec {
  /** 共享工作区根目录 */
  workspace: string;
  /** workspace：直接可写；overlay：私有写入层；none：只读 */
  writable: 'workspace' | 'overlay' | 'none';
  network: 'none' | 'allowlist' | 'full';
  allowHosts?: string[];
  limits: { timeoutMs: number; cpuMs?: number; memoryMb?: number; processes?: number };
  env?: Record<string, string>;
}

export interface SandboxRun {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
}

export interface Sandbox {
  readonly id: string;
  /** 支持的平台，如 ['linux', 'android'] */
  readonly platforms: string[];
  run(
    command: string,
    args: string[],
    spec: SandboxSpec,
    ctx: { signal: AbortSignal; onOutput?(chunk: { stream: 'stdout' | 'stderr'; text: string }): void },
  ): Promise<SandboxRun>;
}
