function parse(version: string): [number, number, number] {
  const [major = 0, minor = 0, patch = 0] = version.replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10));
  return [major, minor, patch];
}

/** 支持 ^、~ 和精确版本三种写法 */
export function satisfies(version: string, range: string): boolean {
  const target = range.trim();
  const [major, minor] = parse(version);

  if (target.startsWith('^')) {
    const [rangeMajor, rangeMinor] = parse(target.slice(1));
    if (major !== rangeMajor) return false;
    return rangeMajor !== 0 || minor === rangeMinor;
  }

  if (target.startsWith('~')) {
    const [rangeMajor, rangeMinor] = parse(target.slice(1));
    return major === rangeMajor && minor === rangeMinor;
  }

  return version === target;
}
