import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** boot 负责装配：把 agentgo.config.json 里的插件都登记为它的依赖 */
const root = new URL('../', import.meta.url).pathname;
const config = JSON.parse(await readFile(join(root, 'agentgo.config.json'), 'utf8'));
const file = join(root, 'packages/boot/package.json');
const pkg = JSON.parse(await readFile(file, 'utf8'));

const dependencies = { ...pkg.dependencies };
for (const name of config.plugins) {
  dependencies[name] = 'workspace:*';
}

pkg.dependencies = Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b)));
await writeFile(file, `${JSON.stringify(pkg, null, 2)}\n`);
console.log(`boot 依赖 ${Object.keys(pkg.dependencies).length} 个包`);
