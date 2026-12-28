<div align="center">
  <img src="docs/hero.svg" alt="flintway web" width="100%" />

  <p>
    <strong>不用装、不用部署后台——打开浏览器，就是一个会反问、会主动找你、能随时插话的 Agent。</strong>
  </p>

  <p>
    <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="https://github.com/flint-way/core">core 内核</a> · <a href="docs/DESIGN.md">设计文档</a>
  </p>
</div>

大多数 Agent 网页版背后都拖着一台服务器：要部署、要运维、你的 Key 和对话都要过它的手。flint-way/web 不一样——[core 内核](https://github.com/flint-way/core) 直接编译成 WebAssembly 跑在你的浏览器里，**没有后台服务**，静态文件扔到任意托管就能用，模型 API 由浏览器直连，数据存在本地 IndexedDB。

![界面](docs/ui.svg)

## 你是不是也遇到过

- 想试个 Agent，先得装环境、起服务、配一堆东西，热情在部署里耗完了
- 需求还没说清，Agent 已经闷头开干，干完发现方向全错
- Agent 跑偏了只能干等它跑完，或者粗暴刷新页面
- 它生成了个 HTML 页面或一份 Markdown，你还得复制出来找地方预览
- 对话和 Key 放在别人服务器上，心里总有点不踏实

## 它能做什么

### ❓ 先问清，再开干
打开「先问清再做」，它不会直接动手：先把你的模糊需求拆成待定决策点，再一次一个问题逐个问你——每个问题给选项、解释术语、说明为什么问。问完汇总成需求单和实施计划，你点头才执行。嫌烦随时点「直接做」跳过。

### 📣 它会主动找你
定时与事件触发的主动唤醒，带打扰门控：免打扰时段、最小间隔、内容去重。它想找你的时候，消息直接出现在对话流里；授权了浏览器通知，还能发系统通知。

### 🖐️ 随时插话改向
生成中途可以停止、插话转向、抢占改向，不用等它跑完。工具执行和计划变更会弹审批卡片，批不批你说了算。

### 👁️ 生成即预览
Markdown、HTML、SVG、Mermaid、代码块自动变成预览卡片，点开进右侧面板。HTML 在沙箱 iframe 里运行，脚本碰不到你的页面和数据。

### 🔒 数据不出浏览器
会话、知识、主动消息都在本地 IndexedDB；模型 Key 只存在本地、由浏览器直连模型 API。没有账号，没有后台，没有第三方经手。

### 🧠 本地知识库
拖拽上传 PDF / Markdown / TXT 或粘贴笔记，跨会话共享，支持 Embedding 检索与离线 TF-IDF 降级。

## 架构

![架构](docs/architecture.zh-CN.svg)

React UI 通过 wasm bridge 调用编译进浏览器的 core 内核（interview / proactive / agent / provider），模型 API 浏览器直连，持久化走 IndexedDB。仓库里也保留了可选的 Go server 形态作为兼容回退，但那不是它的定位——**浏览器就是它的全部运行时**。

## 快速开始

需要 Go 1.27+ 与 Node.js。

```bash
cd frontend
npm install
node scripts/build-wasm.mjs   # 编译 core 内核为 public/flintway.wasm
npm run dev                    # 本地开发
```

生产部署是纯静态的：

```bash
cd frontend
node scripts/build-wasm.mjs
npm run build                  # 产物在 dist/，扔到任意静态托管即可
```

打开页面后在设置里填入模型 API 地址与 Key（只存本地），即可开始对话。

> 可选兼容形态：仓库保留了 Go server 兼容层（`internal/server`），供需要服务端代理的场景接入；默认与推荐形态始终是浏览器 wasm。

## 适合谁 / 不适合谁

**适合**：想零部署试用 Agent 的人、在意数据不出本机的人、需要反问式需求摸底的新手、想把 Agent 嵌进静态站点的开发者。

**不适合**：需要关掉页面后仍后台运行/推送的场景（那是桌面端 app 的定位）、需要多用户账号体系的团队产品、需要本地文件/Shell 工具的重型编码任务（web 工具集刻意只读、零破坏面）。

## 已知限制

如实交代，不藏着：

- **wasm 体积**：内核含三家模型 SDK，wasm 约 60MB（gzip 约 11MB），首次加载需要下载与编译，之后走浏览器缓存。瘦身（core provider 按厂商拆包）在计划中。
- **主动唤醒边界**：页面开着才触发，关页面即停，无后台推送——这是纯浏览器形态的固有边界。
- **刷新恢复**：刷新后反问卡片不自动恢复（进度已持久化，恢复逻辑待补）；主动消息历史刷新后不重显。
- **预览细节**：内嵌预览固定高度内部滚动；仅提取 assistant 内容生成预览卡片。

## 开发

```bash
go vet ./...
go test ./internal/...
GOOS=js GOARCH=wasm go build ./wasm
cd frontend && npx tsc -b && npm run build
```

## 许可证

[MIT](LICENSE)
