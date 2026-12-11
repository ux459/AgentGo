import type { Plugin } from '@agentgo/core';
import type { Board, CanvasBoard, ExportFormat, ExportResult } from '@agentgo/contract-canvas';
import type { ApiHandler } from '@agentgo/contract-protocol';
import type { SessionStore } from '@agentgo/contract-session';

const NODE_W = 200;
const NODE_H = 120;
const PAD = 40;
const FORMATS: ExportFormat[] = ['svg', 'markdown', 'json', 'mermaid'];
const EXTENSION: Record<ExportFormat, string> = { svg: 'svg', markdown: 'md', json: 'json', mermaid: 'mmd' };

export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/canvas-export',
    version: '0.1.0',
    coreApi: '^0.0.1',
    namespace: 'canvas.export',
    provides: ['api'],
    requires: ['@agentgo/canvas-board', '@agentgo/session'],
    api: {
      methods: [
        {
          name: 'canvas.export.render',
          description: '把画布导出成 SVG / Markdown / JSON / Mermaid',
          params: { sessionId: 'string', format: 'svg | markdown | json | mermaid' },
          returns: { format: 'string', filename: 'string', content: 'string' },
        },
      ],
    },
  },
  activate({ register, use, log }) {
    const board = use<CanvasBoard>('board', 'canvas.board');
    const sessions = use<SessionStore>('session', 'session');

    register<ApiHandler>('api', 'canvas.export.render', async (params) => {
      const sessionId = requireString(params, 'sessionId');
      const format = requireString(params, 'format');
      if (format === 'png') {
        throw fail('canvas.export.unsupported', 'PNG 需要图形渲染器：请先导出 SVG 再转 PNG');
      }
      if (!FORMATS.includes(format as ExportFormat)) {
        throw fail('kernel.bad_request', 'format 必须是 svg / markdown / json / mermaid');
      }
      if (!(await sessions.get(sessionId))) throw fail('session.not_found', `会话不存在: ${sessionId}`);

      const current = await board.get(sessionId);
      const typed = format as ExportFormat;
      return {
        format: typed,
        filename: `canvas-${sessionId}.${EXTENSION[typed]}`,
        content: render(current, typed),
      } satisfies ExportResult;
    });

    log('画板导出就绪：SVG / Markdown / JSON / Mermaid');
  },
};

function render(board: Board, format: ExportFormat): string {
  if (format === 'json') return JSON.stringify(board, null, 2);
  if (format === 'svg') return toSvg(board);
  if (format === 'mermaid') return toMermaid(board);
  return toMarkdown(board);
}

function toSvg(board: Board): string {
  const byId = new Map(board.nodes.map((node) => [node.id, node]));
  const width = Math.max(200, ...board.nodes.map((node) => node.x + (node.w ?? NODE_W))) + PAD * 2;
  const height = Math.max(120, ...board.nodes.map((node) => node.y + (node.h ?? NODE_H))) + PAD * 2;

  const links = board.links
    .map((link) => {
      const from = byId.get(link.from);
      const to = byId.get(link.to);
      if (!from || !to) return '';
      const x1 = PAD + from.x + (from.w ?? NODE_W) / 2;
      const y1 = PAD + from.y + (from.h ?? NODE_H) / 2;
      const x2 = PAD + to.x + (to.w ?? NODE_W) / 2;
      const y2 = PAD + to.y + (to.h ?? NODE_H) / 2;
      const line = `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#9ca3af" stroke-width="2" marker-end="url(#arrow)" />`;
      if (!link.label) return line;
      return `${line}\n<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 6}" text-anchor="middle" fill="#6b7280" font-size="12">${escape(link.label)}</text>`;
    })
    .filter(Boolean)
    .join('\n');

  const boxes = board.nodes
    .map((node) => {
      const w = node.w ?? NODE_W;
      const h = node.h ?? NODE_H;
      const lines = wrap(node.text, Math.max(6, Math.floor(w / 14)), 4);
      const text = lines
        .map(
          (line, index) =>
            `<text x="${PAD + node.x + 12}" y="${PAD + node.y + 28 + index * 20}" fill="#1f2937">${escape(line)}</text>`,
        )
        .join('');
      return `<g><rect x="${PAD + node.x}" y="${PAD + node.y}" width="${w}" height="${h}" rx="10" fill="${escape(node.color ?? '#fff7ed')}" stroke="#f97316" stroke-width="1.5" />${text}</g>`;
    })
    .join('\n');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="system-ui, sans-serif" font-size="13">`,
    '<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#9ca3af" /></marker></defs>',
    `<rect width="${width}" height="${height}" fill="#faf7f2" />`,
    links,
    boxes,
    '</svg>',
  ]
    .filter(Boolean)
    .join('\n');
}

function toMarkdown(board: Board): string {
  const byId = new Map(board.nodes.map((node) => [node.id, node]));
  const lines = [
    '# 画布',
    '',
    `${board.nodes.length} 个节点，${board.links.length} 条连线。`,
    '',
    '## 节点',
    '',
    ...board.nodes.map((node) => `- **${node.type}** ${oneLine(node.text)}`),
  ];
  if (board.links.length > 0) {
    lines.push('', '## 连线', '');
    for (const link of board.links) {
      const from = byId.get(link.from);
      const to = byId.get(link.to);
      const label = link.label ? `：${oneLine(link.label)}` : '';
      lines.push(`- ${oneLine(from?.text ?? link.from)} → ${oneLine(to?.text ?? link.to)}${label}`);
    }
  }
  return lines.join('\n');
}

function toMermaid(board: Board): string {
  const ids = new Map<string, string>();
  board.nodes.forEach((node, index) => ids.set(node.id, `n${index}`));

  const lines = ['graph TD'];
  for (const node of board.nodes) {
    lines.push(`  ${ids.get(node.id)}["${mermaidLabel(node.text)}"]`);
  }
  for (const link of board.links) {
    const from = ids.get(link.from);
    const to = ids.get(link.to);
    if (!from || !to) continue;
    lines.push(link.label ? `  ${from} -->|${mermaidLabel(link.label)}| ${to}` : `  ${from} --> ${to}`);
  }
  return lines.join('\n');
}

/** 按字符数折行；中文按一个字算，最多 max 行，超出部分省略 */
function wrap(text: string, perLine: number, max: number): string[] {
  const flat = oneLine(text);
  if (flat === '') return [''];
  const lines: string[] = [];
  for (let start = 0; start < flat.length && lines.length < max; start += perLine) {
    lines.push(flat.slice(start, start + perLine));
  }
  if (flat.length > perLine * max) {
    const last = lines[lines.length - 1];
    lines[lines.length - 1] = `${last.slice(0, Math.max(1, perLine - 1))}…`;
  }
  return lines;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function mermaidLabel(text: string): string {
  return oneLine(text).replace(/"/g, '#quot;');
}

function escape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function requireString(params: unknown, field: string): string {
  if (!isRecord(params) || typeof params[field] !== 'string') {
    throw fail('kernel.bad_request', `params.${field} 必须是字符串`);
  }
  return params[field] as string;
}

function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
