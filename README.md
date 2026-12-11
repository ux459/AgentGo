<div align="center">
  <img src="docs/assets/logo.svg" width="96" alt="AgentGo 图标" />
  <h1>AgentGo</h1>
  <p><strong>自研 agent 的跨端应用</strong><br />Node.js 内核 + React 前端 · 单仓库构建桌面端与手机端</p>
</div>

<img src="docs/assets/divider.svg" width="100%" alt="" />

> [!NOTE]
> 早期骨架阶段：内核目前只有插件契约与注册表，agent 逻辑、通信协议与界面尚未实现。

## 定位

agent 逻辑自己实现，不依赖外部 CLI 的运行时。能力全部按包拆分、可插拔；内核与界面之间只通过一套本地协议通信，因此同一份代码既能打包成桌面软件，也能装进手机。

## 架构

<img src="docs/assets/architecture.svg" width="100%" alt="AgentGo 架构图：in 入口层调用 core 调度核心，boot 负责装配与启动，工具、模型、平台适配以包的形式注册到 core" />

| 层 | 包 | 职责 |
| --- | --- | --- |
| 入口层 | `@agentgo/in` | 把外部通道（HTTP、桌面 IPC、手机桥接、CLI、定时触发、语音）翻译成对 core 的调用 |
| 调度核心 | `@agentgo/core` | 插件契约、注册表、加载与卸载；不认识任何具体实现 |
| 启动层 | `@agentgo/boot` | 读配置、探测环境、装配插件、拉起入口、管理生命周期 |

工具、模型 provider、平台适配各自独立成包，通过 manifest 声明自己提供什么能力、依赖哪个版本的 core 契约。

<img src="docs/assets/divider.svg" width="100%" alt="" />

## 目录

```text
packages/
├── core/             插件契约（manifest / context / plugin）与注册表
├── boot/             启动与装配
├── in/               HTTP 入口层
├── tool-fs-read/     示例工具包：读取文本文件
├── provider-openai/  示例 provider 包
└── adapter-desktop/  示例平台适配包
docs/assets/          自述文件用到的图标与图示
shells/               Electron 桌面壳、Capacitor 手机壳（待建）
web/                  React 前端（待接入）
```

## 插件契约

每个包导出一个 `Plugin`：

```ts
export const fsReadPlugin: Plugin = {
  manifest: {
    name: '@agentgo/tool-fs-read',
    version: '0.1.0',
    coreApi: '^0.1.0',
    provides: ['tool'],
  },
  activate({ register, log }) {
    register('tool', 'fs.read', {
      description: '读取文本文件内容',
      run: (path: string) => readFile(path, 'utf8'),
    });
  },
};
```

| 规则 | 说明 |
| --- | --- |
| 能力范围 | 目前有三类：`tool`、`provider`、`adapter` |
| 越权注册 | 只能注册 manifest 里声明过的能力，否则报错 |
| 版本校验 | 加载时校验 `coreApi` 版本范围，不兼容则拒绝加载 |
| 失败回滚 | 激活过程中抛错会回滚该插件已注册的实现 |
| 卸载释放 | 卸载时按插件释放它注册的全部实现 |

## 当前状态

| 已实现 | 未实现 |
| --- | --- |
| 插件契约与注册表：加载、卸载、版本校验、失败回滚 | agent loop、工具执行、权限审批 |
| HTTP 入口层：`GET /healthz`、`GET /v1/capabilities` | 会话与存储 |
| 三个示例包，用来把契约跑通 | core 与前端之间的消息协议 |
|  | 前端接入、桌面壳、手机壳 |

<img src="docs/assets/divider.svg" width="100%" alt="" />

## 开发

需要 Node.js 22+ 与 pnpm。

```bash
pnpm install
pnpm typecheck   # 对所有包做类型检查
pnpm dev         # 启动内核，默认监听 127.0.0.1:4096
```

启动后可以查看状态与已注册的能力：

```bash
curl http://127.0.0.1:4096/healthz
curl http://127.0.0.1:4096/v1/capabilities
```

## 路线

1. 设计 core 对外协议：消息流、工具调用、审批、文件变更
2. 接入前端（基于 deepseek-ai/chat-demo 改造）
3. Electron 桌面壳
4. 手机壳：Capacitor + 内置 Debian 13 用户空间运行内核
5. 许可证定稿

## 许可

AgentGo 自身采用自定义许可（强署名 + 分发需申请），条款尚未定稿。
第三方组件的许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
