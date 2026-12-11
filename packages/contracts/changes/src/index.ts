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
