<div align="center">
  <img src="docs/assets/logo.svg" width="96" alt="AgentGo 图标" />
  <h1>AgentGo</h1>
  <p><strong>自研 agent 的跨端应用</strong><br />Node.js 内核 + React 前端 · 单仓库构建桌面端与手机端</p>
  <p>v0.1.0 · 代号 Modes</p>
</div>

<img src="docs/assets/divider.svg" width="100%" alt="" />

> [!NOTE]
> v0.1.0（Modes）把模式体系补齐：创造、教育、画板三个模式连同各自的策略、工作区、检查点、产出物、课程、掌握度、练习、讲解、画布、布局、导出全部落地，五个画板工具进注册表，会话强制校验模式；界面新增模式切换与三个工作台（UI 插件 16 → 20）。People、CEO 与 Go 壳仍只有契约。

## 定位

agent 逻辑自己实现，不依赖外部 CLI 的运行时。**一切皆为插件，一个功能一个插件**；内核只负责把插件装进来、让它们互相找得到。内核与界面之间只用一套 WebSocket 协议，因此同一份代码既能打包成桌面软件，也能装进手机。

## 四类东西

| 类别 | 定义 | 包 |
| --- | --- | --- |
| 框架 | 只负责装载插件与注册表，不含任何功能 | `core`（内核侧）、`ui/host`（浏览器侧） |
| 库 | 只提供类型与调用封装，不注册任何东西 | `contracts/*`、`client`、`libs/*`、`ui/kit` |
| 插件 | 一切功能 | `bus`、`in/ws`、`kernel-api`、`tools/*`、`providers/*`、`ui/*`… |
| 壳 | 只打包与启动（Go），不提供 HTTP、不注册能力、不参与协议 | `shells/`（待建） |

插件只依赖 `core` 与 `contracts/*`；插件之间不互相 import，只通过注册表与事件总线协作。前端同理：UI 插件之间只通过宿主服务互相找得到。

## 目录

```text
agentgo.config.json    启动配置：host / port / dataDir / callTimeoutMs / plugins
packages/
├── core/               框架：插件装载 + 服务注册表
├── client/             库：协议客户端
├── contracts/          库：类型契约（protocol、transport、bus、tool、provider、ui…）
├── libs/               库：ids、sse、text-diff、openai-compat
├── bus/                插件：事件总线（seq、环形缓冲、续传）
├── kernel-api/         插件：kernel.* 方法
├── boot/               装配入口：读配置、按依赖顺序装载
├── in/ws/              插件：WebSocket 传输 + /healthz + http 分发
├── auth/               插件：handshake、pairing、devices、ticket
├── store/jsonl/        插件：JSONL 存储
├── session/ history/   插件：会话与单写者租约、消息历史
├── permission/ approval/  插件：权限分档、审批
├── agent/              插件：loop、context、dispatch、control、budget
├── changes/            插件：track、diff
├── sandbox/linux/      插件：命名空间隔离
├── tools/              插件：20 个工具（fs.*、git.*、web.fetch、shell.exec、todo、ask.user、canvas.*）
├── providers/          插件：openai、anthropic、local
├── modes/              插件：chat、create、educate、canvas 四个模式（各含 policy 与功能插件）
└── ui/                 宿主 + ui-kit + 20 个 UI 插件 + ui-serve（静态资源）
scripts/                build-ui.mjs（界面构建）、sync-versions.mjs、sync-boot-deps.mjs
docs/assets/            自述文件用到的图标
```

## 插件契约

每个插件包导出一个 `plugin`：

```ts
export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-fs-read',
    version: '0.0.2',
    coreApi: '^0.0.1',
    namespace: 'fs.read',
    provides: ['tool'],
  },
  activate({ register, log }) {
    register('tool', 'fs.read', tool);
    log('已注册工具 fs.read');
  },
};
```

| 规则 | 说明 |
| --- | --- |
| 命名空间 | 必填；注册 id 必须等于命名空间或以 `命名空间.` 开头 |
| 越权注册 | 只能注册 `provides` 里声明过的能力种类，否则 `kernel.capability_not_declared` |
| 版本校验 | `coreApi` 不满足即 `kernel.core_api_mismatch` |
| 依赖校验 | `requires` 里的插件未加载即 `kernel.dependency_missing`，boot 负责排序 |
| 失败回滚 | 激活过程中抛错会回滚该插件已注册的实现 |
| 卸载释放 | 先中止 `signal`，再 `deactivate`，最后按插件释放注册 |

能力种类是开放字符串，契约由 `@agentgo/contract-*` 定义，内核不解释。

UI 插件两端同构，也是 `manifest + activate(ctx)`：`ctx.register(slot, id, contribution)` 贡献插槽，`ctx.provide` / `ctx.use` / `ctx.tryUse` 注册与取用宿主服务。

## 协议（1.0.0）

只有 WebSocket。所有帧是 JSON，`v` 固定为 `1`：

```jsonc
{"v":1,"type":"hello","protocol":"1.0.0","token":"<设备 token>"}
{"v":1,"type":"call","id":"c_1","plugin":"kernel","method":"ping","params":{}}
{"v":1,"type":"result","id":"c_1","ok":true,"data":{"pong":true,"ts":1760000000000}}
{"v":1,"type":"event","seq":42,"plugin":"kernel","topic":"kernel.plugin.loaded","data":{},"ts":1760000000000}
```

| 方法 | 实现者 |
| --- | --- |
| `hello`（帧） | 传输 |
| `kernel.ping` | `kernel-api` |
| `kernel.plugins.list` | `kernel-api` |
| `kernel.capabilities` | `kernel-api` |
| `kernel.events.subscribe` | `kernel-api`（`{ topics, since? }`，`since` 超出缓冲 → `kernel.resync_required`） |

连接默认不收任何事件；事件由 `bus` 分配 `seq` 并写入环形缓冲（默认 1024 条，`AGENTGO_BUS_BUFFER` 可调）。

## 当前状态

| 已实现 | 只有契约 |
| --- | --- |
| 插件装载、注册表、命名空间与依赖校验 | CEO 模式七功能（team / delegate / team-chat / align / dashboard…） |
| 事件总线：seq、缓冲、订阅、续传判定 | People（跨模式真人扮演插件） |
| WebSocket 传输：握手、信封路由、`/healthz`、`transport` 能力、`http` 分发 | agent 域的 roster 与 messaging |
| `kernel.*` 方法与协议客户端 | 变更集的 merge 与 resolve-the-diff |
| 存储、鉴权（配对码 / 设备 token / 静态票据）、会话租约与模式校验、历史 | 会话分支、草稿、附件、备份 |
| 权限分档与审批（超时与中止一律 deny） | 沙箱的 overlay 私有写入层与网络白名单 |
| 运行域：模型流、工具派发、上下文装配、中止、配额闸 | 远程票据与手机连接 |
| 四个模式（chat / create / educate / canvas）的策略与功能插件 | `chat-presets`、`chat-suggestions`、画板 PNG 导出 |
| 20 个工具、3 个 provider、变更集与 diff、Linux 沙箱 | Go 壳：桌面单文件、Android PRoot；iOS 只做远程宿主 |
| 浏览器界面：宿主 + 20 个 UI 插件 + `ui-serve` + 构建管线 | 许可证条款 |

## 开发

需要 Node.js 22+ 与 pnpm。

```bash
pnpm install
pnpm typecheck   # 对所有包做类型检查
pnpm build:ui    # 构建界面产物到 build/ui（宿主 + 共享依赖 + 插件 chunk）
pnpm dev         # 启动内核，默认监听 127.0.0.1:4096
```

浏览器打开 <http://127.0.0.1:4096/ui/>：回环连接直接是本机身份，无需配对；其他设备先在本机界面的「配对」页生成一次性配对码，再在对方设备上输入（或用 `?code=` 链接）。

- `AGENTGO_UI_DEBUG=1 pnpm build:ui`：不压缩并带 sourcemap。
- `AGENTGO_UI_DIST`：界面产物目录（构建与 `ui-serve` 共用）。

健康检查：

```bash
curl http://127.0.0.1:4096/healthz
```

用协议客户端连上去：

```ts
import { AgentGoClient } from '@agentgo/client';

const client = await AgentGoClient.connect({ url: 'ws://127.0.0.1:4096' });
console.log(await client.call('kernel', 'ping'));
console.log(await client.call('kernel', 'capabilities'));
await client.subscribe(['kernel.*'], 0);
client.on('kernel.*', (event) => console.log(event.topic, event.data));
```

配置在 `agentgo.config.json`，可用 `AGENTGO_HOST`、`AGENTGO_PORT`、`AGENTGO_DATA_DIR`、`AGENTGO_CONFIG` 覆盖。

## 路线

| 版本 | 代号 | 内容 |
| --- | --- | --- |
| v0.0.1 | start-ED | 契约与内核骨架 |
| v0.0.2 | UX | 基础功能与浏览器界面 |
| v0.1.0 | Modes | 创造、教育、画板三个模式与画板工具、会话模式校验、模式切换与三个工作台（当前） |
| v0.2.0 | Team | CEO 七功能、People、roster / messaging、变更 merge / resolve、工作区隔离 |
| v0.3.0 | Remote | 远程票据与手机连接、附件 / 语音 / 引用 |
| v0.4.0 | Shell | Go 壳：桌面 embed 与打包 |
| v0.5.0 | Test | 核心算法单元测试与对抗测试 |
| v0.6.0 | Polish | 性能、动效与文档 |
| v0.9.0 | RC | 全量回归、许可证定稿 |
| v1.0.0 | Complete | 正式版 |

## 许可

AgentGo 自身采用自定义许可（强署名 + 分发需申请），条款尚未定稿。
第三方组件的许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
