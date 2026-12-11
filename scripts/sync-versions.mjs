import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** 把所有工作区包的版本同步到根版本 */
const root = new URL('../', import.meta.url).pathname;
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

async function packagesIn(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => join(dir, entry.name));
}

const candidates = [
  ...(await packagesIn(join(root, 'packages'))),
  ...(await packagesIn(join(root, 'packages', 'contracts'))),
];

const level2 = [];
for (const dir of candidates) {
  level2.push(...(await packagesIn(dir)));
}
candidates.push(...level2);

let updated = 0;
for (const dir of candidates) {
  const file = join(dir, 'package.json');
  const raw = await readFile(file, 'utf8').catch(() => undefined);
  if (!raw) continue;
  const pkg = JSON.parse(raw);
  if (pkg.version === version) continue;
  pkg.version = version;
  await writeFile(file, `${JSON.stringify(pkg, null, 2)}\n`);
  updated += 1;

  // 插件 manifest 里的 version 与包版本保持一致
  const source = join(dir, 'src', 'index.ts');
  const code = await readFile(source, 'utf8').catch(() => undefined);
  if (code?.includes('coreApi:')) {
    const next = code.replace(/(\bversion: ')\d+\.\d+\.\d+(')/, `$1${version}$2`);
    if (next !== code) await writeFile(source, next);
  }
}
console.log(`版本 ${version}，更新 ${updated} 个包`);
