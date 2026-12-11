<div align="center">
  <img src="docs/assets/logo.svg" width="96" alt="AgentGo 图标" />
  <h1>AgentGo</h1>
  <p><strong>自研 agent 的跨端应用</strong><br />Node.js 内核 + React 前端 · 单仓库构建桌面端与手机端</p>
  <p>v0.0.1 · 代号 start-ED</p>
</div>

<img src="docs/assets/divider.svg" width="100%" alt="" />

> [!NOTE]
> v0.0.1 只落地内核骨架：插件装载、事件总线、WebSocket 传输与 `kernel.*` 方法。agent 调度、工具集、模式与界面只有契约，没有实现。

## 定位

agent 逻辑自己实现，不依赖外部 CLI 的运行时。**一切皆为插件，一个功能一个插件**；内核只负责把插件装进来、让它们互相找得到。内核与界面之间只用一套 WebSocket 协议，因此同一份代码既能打包成桌面软件，也能装进手机。

## 四类东西

| 类别 | 定义 | 包 |
| --- | --- | --- |
| 框架 | 只负责装载插件与注册表，不含任何功能 | `core`（内核侧）、`ui/host`（浏览器侧，待建） |
| 库 | 只提供类型与调用封装，不注册任何东西 | `contracts/*`、`client` |
| 插件 | 一切功能 | `bus`、`in/ws`、`kernel-api`、`tools/*`、`providers/*`… |
| 壳 | 只打包与启动（Go），不提供 HTTP、不注册能力、不参与协议 | `shells/`（待建） |

插件只依赖 `core` 与 `contracts/*`；插件之间不互相 import，只通过注册表与事件总线协作。

## 目录

```text
agentgo.config.json    启动配置：host / port / dataDir / callTimeoutMs / plugins
packages/
├── core/               框架：插件装载 + 服务注册表
├── client/             库：协议客户端
├── contracts/          库：类型契约（protocol、transport、bus、tool、provider…）
├── bus/                插件：事件总线（seq、环形缓冲、续传）
├── kernel-api/         插件：kernel.* 方法
├── boot/               装配入口：读配置、按依赖顺序装载
├── in/ws/              插件：WebSocket 传输 + /healthz
├── tools/fs-read/      插件：工具 fs.read
└── providers/openai/   插件：OpenAI 兼容端点（listModels）
docs/assets/            自述文件用到的图标
```

## 插件契约

每个插件包导出一个 `plugin`：

```ts
export const plugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-fs-read',
    version: '0.0.1',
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
| 插件装载、注册表、命名空间与依赖校验 | agent 域：loop、context、dispatch、roster、messaging、budget |
| 事件总线：seq、缓冲、订阅、续传判定 | 会话、存储、鉴权、权限审批、变更集、沙箱 |
| WebSocket 传输：握手、信封路由、`/healthz`、`transport` 能力 | 工具清单里的其余 11 个工具 |
| `kernel.*` 四个方法与协议客户端 | 五个模式（含 CEO）与 People |
| 工具 `fs.read`、provider `openai.listModels` | UI 宿主与 UI 插件、Go 壳 |

## 开发

需要 Node.js 22+ 与 pnpm。

```bash
pnpm install
pnpm typecheck   # 对所有包做类型检查
pnpm dev         # 启动内核，默认监听 127.0.0.1:4096
```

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

1. agent 域与工具集落地（先只读工具，再写入与沙箱）
2. 会话、存储、权限审批、变更集
3. 模式与 People
4. UI 宿主与 UI 插件
5. Go 壳：桌面单文件、Android PRoot；iOS 只做远程宿主
6. 许可证定稿

## 许可

AgentGo 自身采用自定义许可（强署名 + 分发需申请），条款尚未定稿。
第三方组件的许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
