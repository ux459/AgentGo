export interface KernelConfig {
  host: string;
  port: number;
  dataDir: string;
  callTimeoutMs: number;
  /** 审批等待上限，缺省 5 分钟 */
  approvalTimeoutMs?: number;
  /** 单次运行上限，缺省 10 分钟 */
  runTimeoutMs?: number;
  /** 默认模型，缺省由调度层取第一个可用 provider */
  model?: { provider: string; model: string };
}
