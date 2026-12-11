type Triple = [number, number, number];

function parse(version: string): Triple {
  const [major = 0, minor = 0, patch = 0] = version
    .trim()
    .replace(/^v/, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10));
  return [major, minor, patch];
}

function compare(a: Triple, b: Triple): number {
  for (let i = 0; i < 3; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** 支持 ^、~ 和精确版本三种写法 */
export function satisfies(version: string, range: string): boolean {
  const target = range.trim();
  const current = parse(version);

  if (target.startsWith('^')) {
    const base = parse(target.slice(1));
    // ^ 允许改动最左侧的非零位：1.2.3 → <2.0.0；0.2.3 → <0.3.0；0.0.3 → <0.0.4
    const upper: Triple =
      base[0] > 0 ? [base[0] + 1, 0, 0] : base[1] > 0 ? [0, base[1] + 1, 0] : [0, 0, base[2] + 1];
    return compare(current, base) >= 0 && compare(current, upper) < 0;
  }

  if (target.startsWith('~')) {
    const base = parse(target.slice(1));
    const upper: Triple = [base[0], base[1] + 1, 0];
    return compare(current, base) >= 0 && compare(current, upper) < 0;
  }

  return compare(current, parse(target)) === 0;
}
