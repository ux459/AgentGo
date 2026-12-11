import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** 把所有工作区包的版本同步到根版本（含插件 manifest 里的 version 字段） */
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
let manifests = 0;
for (const dir of candidates) {
  const file = join(dir, 'package.json');
  const raw = await readFile(file, 'utf8').catch(() => undefined);
  if (!raw) continue;
  const pkg = JSON.parse(raw);
  if (pkg.version !== version) {
    pkg.version = version;
    await writeFile(file, `${JSON.stringify(pkg, null, 2)}\n`);
    updated += 1;
  }

  // 插件 manifest 里的 version 与包版本保持一致；内核插件是 .ts，界面插件是 .tsx
  for (const name of ['index.ts', 'index.tsx']) {
    const source = join(dir, 'src', name);
    const code = await readFile(source, 'utf8').catch(() => undefined);
    if (!code) continue;
    const next = code.replace(/(\bversion: ')\d+\.\d+\.\d+(')/g, `$1${version}$2`);
    if (next !== code) {
      await writeFile(source, next);
      manifests += 1;
    }
  }
}
console.log(`版本 ${version}，更新 ${updated} 个包、${manifests} 个 manifest`);
