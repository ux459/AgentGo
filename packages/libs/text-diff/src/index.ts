export interface DiffOp {
  type: 'equal' | 'add' | 'remove';
  text: string;
}

export interface DiffStat {
  additions: number;
  deletions: number;
}

/** 中间段超过这个规模就不做逐行 LCS，整块替换 */
const MAX_MATRIX = 4_000_000;

export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** 行级差异：先剥掉公共前后缀，再对中间段做 LCS */
export function diffLines(before: string, after: string): DiffOp[] {
  const a = splitLines(before);
  const b = splitLines(after);

  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;

  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1;
  }

  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  const ops: DiffOp[] = [];

  for (let index = 0; index < head; index += 1) ops.push({ type: 'equal', text: a[index] });
  ops.push(...diffMiddle(midA, midB));
  for (let index = a.length - tail; index < a.length; index += 1) ops.push({ type: 'equal', text: a[index] });

  return ops;
}

export function countChanges(before: string, after: string): DiffStat {
  let additions = 0;
  let deletions = 0;
  for (const op of diffLines(before, after)) {
    if (op.type === 'add') additions += 1;
    else if (op.type === 'remove') deletions += 1;
  }
  return { additions, deletions };
}

/** 统一补丁；两边内容相同返回空串 */
export function unifiedDiff(path: string, before: string, after: string, context = 3): string {
  const ops = diffLines(before, after);
  if (ops.every((op) => op.type === 'equal')) return '';

  const entries: Array<{ op: DiffOp; oldLine: number; newLine: number }> = [];
  let oldLine = 1;
  let newLine = 1;
  for (const op of ops) {
    entries.push({ op, oldLine, newLine });
    if (op.type !== 'add') oldLine += 1;
    if (op.type !== 'remove') newLine += 1;
  }

  const hunks: Array<{ from: number; to: number }> = [];
  entries.forEach((entry, index) => {
    if (entry.op.type === 'equal') return;
    const from = Math.max(0, index - context);
    const to = Math.min(entries.length - 1, index + context);
    const last = hunks.at(-1);
    if (last && from <= last.to + 1) {
      last.to = Math.max(last.to, to);
    } else {
      hunks.push({ from, to });
    }
  });

  const lines: string[] = [`--- a/${path}`, `+++ b/${path}`];
  for (const { from, to } of hunks) {
    const slice = entries.slice(from, to + 1);
    const oldCount = slice.filter((entry) => entry.op.type !== 'add').length;
    const newCount = slice.filter((entry) => entry.op.type !== 'remove').length;
    const oldStart = slice.find((entry) => entry.op.type !== 'add')?.oldLine ?? 0;
    const newStart = slice.find((entry) => entry.op.type !== 'remove')?.newLine ?? 0;
    lines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const { op } of slice) {
      const mark = op.type === 'add' ? '+' : op.type === 'remove' ? '-' : ' ';
      lines.push(`${mark}${op.text}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

function diffMiddle(a: string[], b: string[]): DiffOp[] {
  if (a.length === 0 && b.length === 0) return [];
  if (a.length === 0) return b.map((text) => ({ type: 'add', text }));
  if (b.length === 0) return a.map((text) => ({ type: 'remove', text }));
  if (a.length * b.length > MAX_MATRIX) {
    return [...a.map((text) => ({ type: 'remove' as const, text })), ...b.map((text) => ({ type: 'add' as const, text }))];
  }

  const width = b.length + 1;
  const table = new Int32Array((a.length + 1) * width);
  for (let row = a.length - 1; row >= 0; row -= 1) {
    for (let column = b.length - 1; column >= 0; column -= 1) {
      table[row * width + column] =
        a[row] === b[column]
          ? table[(row + 1) * width + column + 1] + 1
          : Math.max(table[(row + 1) * width + column], table[row * width + column + 1]);
    }
  }

  const ops: DiffOp[] = [];
  let row = 0;
  let column = 0;
  while (row < a.length && column < b.length) {
    if (a[row] === b[column]) {
      ops.push({ type: 'equal', text: a[row] });
      row += 1;
      column += 1;
    } else if (table[(row + 1) * width + column] >= table[row * width + column + 1]) {
      ops.push({ type: 'remove', text: a[row] });
      row += 1;
    } else {
      ops.push({ type: 'add', text: b[column] });
      column += 1;
    }
  }
  while (row < a.length) ops.push({ type: 'remove', text: a[row++] });
  while (column < b.length) ops.push({ type: 'add', text: b[column++] });

  return ops;
}
