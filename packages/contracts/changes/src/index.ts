export interface ChangeFile {
  path: string;
  kind: 'create' | 'modify' | 'delete' | 'rename';
  additions: number;
  deletions: number;
  beforeHash?: string;
  afterHash?: string;
}

export interface ChangeSet {
  /** chg_<ulid> */
  id: string;
  /** 产生它的 agent 或 run */
  owner: string;
  /** 基线版本（共享工作区快照 id） */
  base: string;
  files: ChangeFile[];
  createdAt: number;
  sessionId?: string;
  runId?: string;
  /** 产生它的工具名 */
  tool?: string;
  /** 本变更集回滚的是哪个变更集 */
  reverts?: string;
}

export interface Conflict {
  path: string;
  base?: string;
  ours: string;
  theirs: string;
}

export interface MergeResult {
  status: 'clean' | 'conflict' | 'applied';
  conflicts?: Conflict[];
  applied?: string[];
}

export interface ResolveResult {
  /** 解决后的新变更集 */
  changeSet: ChangeSet;
  /** 解决说明 */
  notes: string[];
}

/** 变更前后的文件正文，供 diff 与回滚使用 */
export interface ChangeBlob {
  path: string;
  kind: ChangeFile['kind'];
  before?: string;
  after?: string;
}

export interface ChangeCapture {
  /** 捕获令牌，commit 时凭它取回写入前的内容 */
  token: string;
  workspace: string;
  paths: string[];
}

export interface Changes {
  readonly id: string;
  /** 写入前捕获路径内容；paths 为空或文件过大时返回 undefined */
  capture(input: { workspace: string; paths: string[] }): Promise<ChangeCapture | undefined>;
  /** 写入后比对并产出变更集；没有实际变化时返回 undefined */
  commit(input: {
    capture: ChangeCapture;
    sessionId: string;
    runId?: string;
    owner: string;
    tool: string;
  }): Promise<ChangeSet | undefined>;
  list(sessionId?: string): Promise<ChangeSet[]>;
  get(id: string): Promise<ChangeSet | undefined>;
  blobs(changeSetId: string): Promise<ChangeBlob[]>;
  /** 把已落地的变更集反向应用到工作区，并产出回滚变更集 */
  revert(changeSetId: string): Promise<ChangeSet>;
}
