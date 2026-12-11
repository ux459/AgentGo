export type CanvasNodeType = 'text' | 'card' | 'group' | 'image';

export interface CanvasNode {
  /** nd_<ulid> */
  id: string;
  type: CanvasNodeType;
  text: string;
  x: number;
  y: number;
  w?: number;
  h?: number;
  color?: string;
  createdAt: number;
  updatedAt: number;
}

export interface CanvasLink {
  /** lk_<ulid> */
  id: string;
  from: string;
  to: string;
  label?: string;
}

export interface Board {
  sessionId: string;
  /** 每次写入加一，UI 靠它判断是否需要重拉 */
  version: number;
  nodes: CanvasNode[];
  links: CanvasLink[];
  updatedAt: number;
}

export interface NodeInput {
  type?: CanvasNodeType;
  text: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  color?: string;
}

export interface NodePatch {
  text?: string;
  type?: CanvasNodeType;
  color?: string;
  w?: number;
  h?: number;
}

export interface LinkInput {
  from: string;
  to: string;
  label?: string;
}

/** 画布能力：节点、连线、位置与持久化；由 canvas-board 提供 */
export interface CanvasBoard {
  readonly id: string;
  get(sessionId: string): Promise<Board>;
  addNode(sessionId: string, input: NodeInput): Promise<CanvasNode>;
  updateNode(sessionId: string, nodeId: string, patch: NodePatch): Promise<CanvasNode>;
  moveNode(sessionId: string, nodeId: string, x: number, y: number): Promise<CanvasNode>;
  /** 连带删除挂在该节点上的连线 */
  removeNode(sessionId: string, nodeId: string): Promise<{ removed: string; links: string[] }>;
  addLink(sessionId: string, input: LinkInput): Promise<CanvasLink>;
  removeLink(sessionId: string, linkId: string): Promise<CanvasLink>;
  clear(sessionId: string): Promise<Board>;
}

export type LayoutAlgorithm = 'grid' | 'tree' | 'flow';

export interface LayoutResult {
  algorithm: LayoutAlgorithm;
  moved: number;
}

export type ExportFormat = 'svg' | 'markdown' | 'json' | 'mermaid';

export interface ExportResult {
  format: ExportFormat;
  filename: string;
  content: string;
}
