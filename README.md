# AgentGo

自研 agent 的跨端应用：Node.js 内核 + React 前端，单仓库构建桌面与手机。

## 结构

```text
packages/
├── core/            调度核心：插件契约、注册表、加载与卸载
├── boot/            启动层：装配插件、拉起入口通道
├── in/              入口层：把外部通道（HTTP 等）翻译成对 core 的调用
├── tool-fs-read/    示例工具包
├── provider-openai/ 示例模型 provider 包
└── adapter-desktop/ 示例平台适配包
shells/              Electron 桌面壳、Capacitor 手机壳（待建）
web/                 React 前端（待接入）
```

## 插件契约

每个包导出 `Plugin`：

- `manifest.name` / `manifest.version`
- `manifest.coreApi` — 依赖的 core 契约版本范围，加载时校验
- `manifest.provides` — 声明提供的能力（`tool` / `provider` / `adapter`）
- `activate(ctx)` — 注册实现；`deactivate()` 可选

core 只认契约，不认具体实现；工具、provider、平台适配都按包拆分，可运行时加载与卸载。

## 开发

```bash
pnpm install
pnpm typecheck
pnpm dev
```

## 许可

AgentGo 自身采用自定义许可（强署名 + 分发需申请），条款待定稿。
第三方组件的许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
