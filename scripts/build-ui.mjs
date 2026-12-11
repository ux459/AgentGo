#!/usr/bin/env node
// 构建界面产物：宿主 + 共享依赖 + 插件，各自一个 chunk，运行时用 import map 拼起来。
// 约束：插件之间只允许 import type（构建时擦除），运行时绑定一律走宿主服务。
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, process.env.AGENTGO_UI_DIST ?? 'build/ui');
const debug = Boolean(process.env.AGENTGO_UI_DEBUG);

/** 共享单例：只能有一份实例，所以走 import map 而不是各自打包 */
const SHARED = {
  react: { file: 'react', from: 'react', dir: 'packages/ui/host', cjs: true },
  'react/jsx-runtime': { file: 'react-jsx-runtime', from: 'react/jsx-runtime', dir: 'packages/ui/host', cjs: true },
  'react-dom/client': { file: 'react-dom-client', from: 'react-dom/client', dir: 'packages/ui/host', cjs: true },
  zustand: { file: 'zustand', from: 'zustand', dir: 'packages/ui/host', cjs: true },
  '@agentgo/contract-ui': { file: 'agentgo-contract-ui', from: './src/index.ts', dir: 'packages/contracts/ui' },
  '@agentgo/client': { file: 'agentgo-client', from: './src/index.ts', dir: 'packages/client' },
  '@agentgo/ui-kit': { file: 'agentgo-ui-kit', from: './src/index.tsx', dir: 'packages/ui/kit' },
};

const EXTERNAL = Object.keys(SHARED);
const BOOTSTRAP = new Set(['@agentgo/ui-connection', '@agentgo/ui-pairing']);

/**
 * CJS 里的 require('react') 在 ESM 产物里会变成 __require()，浏览器直接抛错；
 * 改成一张静态 import 的垫片，共享单例仍然是同一份。
 */
const requireShim = {
  name: 'require-shim',
  setup(builder) {
    builder.onResolve({ filter: /.*/ }, (args) => {
      if (args.kind !== 'require-call' || !EXTERNAL.includes(args.path)) return null;
      return { path: args.path, namespace: 'require-shim' };
    });
    builder.onLoad({ filter: /.*/, namespace: 'require-shim' }, (args) => ({
      contents: `import mod from ${JSON.stringify(args.path)};\nmodule.exports = mod;\n`,
      loader: 'js',
      resolveDir: root,
    }));
  },
};

const common = {
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  jsx: 'automatic',
  loader: { '.css': 'css', '.module.css': 'local-css' },
  define: { 'process.env.NODE_ENV': debug ? '"development"' : '"production"' },
  sourcemap: debug,
  logLevel: 'warning',
  plugins: [requireShim],
};

/**
 * 压缩标识符会把 CSS Modules 的类名压成 .a/.b 这种短名，而每个 chunk 是单独构建的，
 * 不同插件的同名短类会互相覆盖（界面直接白屏）。带 CSS Modules 的 chunk 不压标识符，
 * 类名保持 <文件>_<类名>，全局唯一。
 */
const minifyFor = (hasCssModules) => {
  if (debug) return {};
  if (hasCssModules) return { minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: false };
  return { minify: true };
};

async function exists(path) {
  return Boolean(await stat(path).catch(() => undefined));
}

async function readUiApi() {
  const source = await readFile(join(root, 'packages/contracts/ui/src/index.ts'), 'utf8');
  const match = source.match(/export const UI_API = '([^']+)'/);
  if (!match) throw new Error('契约里找不到 UI_API');
  return match[1];
}

async function collectPlugins() {
  const base = join(root, 'packages/ui');
  const entries = [];
  for (const item of await readdir(base, { withFileTypes: true })) {
    if (!item.isDirectory()) continue;
    const manifestPath = join(base, item.name, 'package.json');
    if (!(await exists(manifestPath))) continue;
    const pkg = JSON.parse(await readFile(manifestPath, 'utf8'));
    const ui = pkg.agentgo?.ui;
    if (ui?.role !== 'plugin') continue;
    const source = join(base, item.name, pkg.exports['.'].replace(/^\.\//, ''));
    if (!(await exists(source))) throw new Error(`${pkg.name} 的入口不存在：${source}`);
    entries.push({
      name: pkg.name,
      chunk: item.name,
      source,
      order: ui.order ?? 100,
      bootstrap: BOOTSTRAP.has(pkg.name),
    });
  }
  entries.sort((a, b) => a.order - b.order || a.chunk.localeCompare(b.chunk));
  return entries;
}

async function emit(entry, outfile, { cssModules = true } = {}) {
  const result = await build({
    ...common,
    ...minifyFor(cssModules),
    entryPoints: [entry],
    outfile,
    external: [...EXTERNAL].filter((name) => name !== entry),
  });
  const css = outfile.replace(/\.js$/, '.css');
  const hasCss = await exists(css);
  return { warnings: result.warnings.length, css: hasCss };
}

/** 每个共享模块实际导出的名字，构建完用来校验各 chunk 的具名导入 */
const sharedExports = new Map();

async function buildShared() {
  const previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = debug ? 'development' : 'production';
  try {
    for (const [specifier, info] of Object.entries(SHARED)) {
      const outfile = join(out, '_vendor', `${info.file}.js`);
      // 必须解析成真实文件再打包：esbuild 把 external 当前缀匹配，
      // 直接写 'react/jsx-runtime' 会因为 external 里有 'react' 而变成自引用
      const require = createRequire(join(root, info.dir, 'package.json'));
      const target = info.from.startsWith('.') ? join(root, info.dir, info.from) : require.resolve(info.from);

      let contents;
      if (info.cjs) {
        // CJS 没有静态导出：export * 只会得到动态命名空间，浏览器具名导入会失败
        const names = Object.keys(require(info.from)).filter((name) => name !== 'default' && name !== '__esModule');
        contents = [
          `import mod from ${JSON.stringify(target)};`,
          'export default mod;',
          ...names.map((name) => `export const ${name} = mod.${name};`),
        ].join('\n');
        sharedExports.set(specifier, new Set([...names, 'default']));
      } else {
        contents = `export * from ${JSON.stringify(target)};`;
      }

      await build({
        ...common,
        ...minifyFor(specifier === '@agentgo/ui-kit'),
        stdin: { contents, resolveDir: join(root, info.dir), sourcefile: `${info.file}.js`, loader: 'js' },
        outfile,
        external: EXTERNAL.filter((name) => name !== specifier),
      });

      if (!sharedExports.has(specifier)) sharedExports.set(specifier, await staticExports(outfile));
    }
  } finally {
    process.env.NODE_ENV = previousEnv;
  }
}

async function staticExports(file) {
  const text = await readFile(file, 'utf8');
  const names = new Set();
  for (const match of text.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of match[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) names.add(name);
    }
  }
  for (const match of text.matchAll(/export\s+(?:const|let|var|function|class)\s+([A-Za-z0-9_$]+)/g)) {
    names.add(match[1]);
  }
  return names;
}

/** chunk 里从裸模块具名/默认导入了什么 */
async function importedNames(file) {
  const text = await readFile(file, 'utf8');
  const found = new Map();
  const add = (specifier, name) => {
    if (!found.has(specifier)) found.set(specifier, new Set());
    found.get(specifier).add(name);
  };
  for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
    for (const part of match[1].split(',')) {
      const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0];
      if (name) add(match[2], name);
    }
  }
  for (const match of text.matchAll(/import\s+([A-Za-z0-9_$]+)\s*from\s*["']([^"']+)["']/g)) {
    add(match[2], 'default');
  }
  return found;
}

const BARE = [/from\s*["']([^"'.][^"']*)["']/g, /(?:^|[;\s])import\s*["']([^"'.][^"']*)["']/g, /import\s*\(\s*["']([^"'.][^"']*)["']/g];

async function bareImports(file) {
  const text = await readFile(file, 'utf8');
  const found = new Set();
  for (const pattern of BARE) {
    for (const match of text.matchAll(pattern)) found.add(match[1]);
  }
  return [...found];
}

async function main() {
  await rm(out, { recursive: true, force: true });
  await mkdir(join(out, 'plugins'), { recursive: true });
  await mkdir(join(out, '_vendor'), { recursive: true });

  const plugins = await collectPlugins();
  const uiApi = await readUiApi();

  await buildShared();
  await emit(join(root, 'packages/ui/host/src/index.tsx'), join(out, 'host.js'), { cssModules: false });

  const manifestPlugins = [];
  for (const plugin of plugins) {
    const outfile = join(out, 'plugins', `${plugin.chunk}.js`);
    const { css } = await emit(plugin.source, outfile);
    manifestPlugins.push({
      name: plugin.name,
      entry: `plugins/${plugin.chunk}.js`,
      ...(css ? { styles: [`plugins/${plugin.chunk}.css`] } : {}),
      ...(plugin.bootstrap ? { bootstrap: true } : {}),
    });
  }

  const vendorStyles = [];
  for (const file of await readdir(join(out, '_vendor'))) {
    if (file.endsWith('.css')) vendorStyles.push(`_vendor/${file}`);
  }
  vendorStyles.sort();

  const manifest = {
    uiApi,
    builtAt: new Date().toISOString(),
    host: { entry: 'host.js', styles: ['host.css'] },
    vendor: { styles: vendorStyles },
    plugins: manifestPlugins,
  };
  await writeFile(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const importMap = { imports: {} };
  for (const [specifier, info] of Object.entries(SHARED)) {
    importMap.imports[specifier] = `./_vendor/${info.file}.js`;
  }

  const template = await readFile(join(root, 'packages/ui/host/src/index.html'), 'utf8');
  const html = template
    .replace('<!--IMPORT_MAP-->', () => `<script type="importmap">${JSON.stringify(importMap)}</script>`)
    .replace('<!--HOST_STYLES-->', () => '<link rel="stylesheet" href="./host.css" />')
    .replace('<!--HOST_ENTRY-->', () => '<script type="module" src="./host.js"></script>');
  await writeFile(join(out, 'index.html'), html);

  // 校验：任何裸导入都必须落在 import map 里，否则浏览器会直接报模块找不到；
  // 共享 chunk 更不能导入自己（自引用会在浏览器里变成死循环）；
  // 具名导入的名字必须真的被共享 chunk 静态导出（export * 对 CJS 无效）
  const own = new Map(Object.entries(SHARED).map(([specifier, info]) => [`_vendor/${info.file}.js`, specifier]));
  const chunks = ['host.js', ...manifestPlugins.map((entry) => entry.entry), ...[...own.keys()]];
  const problems = [];
  for (const file of chunks) {
    const source = await readFile(join(out, file), 'utf8');
    if (source.includes('Dynamic require of')) problems.push(`${file} 里残留了无法在浏览器运行的动态 require`);
    for (const specifier of await bareImports(join(out, file))) {
      if (!importMap.imports[specifier]) problems.push(`${file} 导入了未映射的模块 ${specifier}`);
      else if (own.get(file) === specifier) problems.push(`${file} 导入了自己（${specifier}）`);
    }
    for (const [specifier, names] of await importedNames(join(out, file))) {
      const exported = sharedExports.get(specifier);
      if (!exported) continue;
      for (const name of names) {
        if (!exported.has(name)) problems.push(`${file} 从 ${specifier} 导入了不存在的 ${name}`);
      }
    }
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(`✗ ${problem}`);
    process.exitCode = 1;
    return;
  }

  // 校验：类名不能跨样式文件重复——各 chunk 单独构建，重名会让后加载的样式覆盖先加载的
  const owners = new Map();
  const stylesheets = ['host.css', ...vendorStyles, ...manifestPlugins.flatMap((entry) => entry.styles ?? [])];
  for (const file of stylesheets) {
    const source = await readFile(join(out, file), 'utf8');
    for (const match of source.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)) {
      if (!owners.has(match[1])) owners.set(match[1], new Set());
      owners.get(match[1]).add(file);
    }
  }
  const clashes = [...owners].filter(([, files]) => files.size > 1);
  if (clashes.length > 0) {
    for (const [name, files] of clashes.slice(0, 20)) console.error(`✗ 类名 .${name} 重复出现在 ${[...files].join('、')}`);
    process.exitCode = 1;
    return;
  }

  const total = 1 + plugins.length + Object.keys(SHARED).length;
  console.log(`界面构建完成：${total} 个 chunk → ${out}`);
  console.log(`  宿主 host.js${manifest.host.styles.length ? ` + ${manifest.host.styles.join('、')}` : ''}`);
  console.log(`  共享 ${Object.keys(SHARED).length} 个：${Object.keys(SHARED).join('、')}`);
  console.log(`  插件 ${plugins.length} 个（引导：${plugins.filter((p) => p.bootstrap).map((p) => p.chunk).join('、')}）`);
}

await main();
