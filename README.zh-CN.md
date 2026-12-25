<div align="center">
  <a href="https://github.com/flint-way/web">
    <img src="docs/hero.svg" alt="Flintway Web Hero Banner" width="100%" />
  </a>

  <p align="center">
    <strong>Flintway 沙箱隔离 Web 工作台与 REST/SSE 服务 —— 极简黑白单色 React 19 工作台通过 <code>go:embed</code> 编入单个 Go 二进制，内置严格 WorkDir 隔离与 HTTP 安全中间件。</strong>
  </p>

  <p align="center">
    <a href="https://go.dev/"><img src="https://img.shields.io/badge/Go-1.27+-18181b?style=flat-square&logo=go&logoColor=white" alt="Go 1.27+" /></a>
    <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19-18181b?style=flat-square&logo=react&logoColor=white" alt="React 19" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="MIT License" /></a>
    <a href="https://github.com/flint-way/core"><img src="https://img.shields.io/badge/Core-flint--way%2Fcore-18181b?style=flat-square" alt="Powered by flint-way/core" /></a>
    <a href="https://github.com/flint-way/web/stargazers"><img src="https://img.shields.io/github/stars/flint-way/web?style=flat-square&color=18181b&labelColor=27272a" alt="GitHub Stars" /></a>
  </p>

  <p align="center">
    <a href="README.md">English</a> | <strong>简体中文</strong>
  </p>

  <p align="center">
    <a href="#工作台能力">工作台能力</a> ·
    <a href="#安全边界">安全边界</a> ·
    <a href="#系统架构">系统架构</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#路线图">路线图</a>
  </p>
</div>

---

## Flintway 四仓生态

| 仓库 | 定位 | 仓库地址 |
| :--- | :--- | :--- |
| **`flint-way/core`** | 纯 Go 多智能体内核与 SDK | [github.com/flint-way/core](https://github.com/flint-way/core) |
| **`flint-way/cli`** | 独立纯终端 REPL 与 CLI | [github.com/flint-way/cli](https://github.com/flint-way/cli) |
| **`flint-way/web`** | 沙箱隔离 Web 工作台（**本仓库**） | [github.com/flint-way/web](https://github.com/flint-way/web) |
| **`flint-way/app`** | Wails v3 原生桌面工作站 | [github.com/flint-way/app](https://github.com/flint-way/app) |

---

## 工作台能力

- **极简黑白单色双主题 UI**：基于 React 19、Vite 6、Tailwind CSS 4 与 Radix UI 构建的高对比黑白/银灰工作台，暗/亮双主题自洽，将全部视觉聚焦留给代码 Diff 与 Flintway Logo 的一抹暖琥珀火星。
- **单二进制零依赖交付**：前端构建产物输出至 `internal/ui/assets/` 并经 `go:embed`（`embed.FS`）内嵌进 Go 二进制，生产部署无需 Node.js 环境。
- **全栈 Agentic 工作台**：
  - **对话与人机协同（HITL）**：SSE 实时流式推理、`@文件名` 引用、`/` 快捷指令、`Ctrl+Shift+P` 命令面板、L1/L2 工具审批、计划审批与结构化提问卡片。
  - **时间旅行与 Dry-Run 预演**：暂存写操作并实时预览 Unified Diff，配合 `.flintway/verify.json` 一键提交与失败自动回滚，支持任意轮次检查点回退与分叉。
  - **反事实轨迹回放**：在工作台内直接切换模型/提示词重跑历史 JSONL 轨迹，并对比 `DiffReplays` 分叉点与 Token/成本差异。
  - **可观测与治理面板**：按模型分账指标、缓存命中率、工具风控权限矩阵、模型熔断路由与本地 RAG 知识库管理。

---

## 安全边界

**Flintway Web** 在 `internal/runtime/runtime.go` 与 `internal/server/middleware.go` 中强制执行面向浏览器/远程暴露的安全隔离：

| 防护层 | 实际约束 |
| :--- | :--- |
| **工作区文件沙箱** | `sandbox.Unrestricted = false` —— 所有文件读写与检索严格锁死在 `WorkDir` 内，防路径穿越 |
| **禁用 Shell 与宿主工具** | `AllowShell = false`；不注册 `sys_inspect`、`clipboard`、`open_target`、后台 Shell 任务及 `hooks.json` |
| **默认环回监听与防重绑定** | 默认仅监听 `127.0.0.1:8080`；`WithSecurity` 中间件校验 `Host` 与 `Origin`，阻断 DNS Rebinding 与跨站调用 |
| **公网鉴权与优雅退出** | 监听非环回地址支持 `FLINTWAY_API_TOKEN` Bearer 鉴权与 `FLINTWAY_ALLOWED_ORIGINS` 白名单，并监听 `SIGINT`/`SIGTERM` 优雅停机 |

---

## 系统架构

```mermaid
flowchart LR
    UI["浏览器前端 (React 19 + Vite 6 + Tailwind 4)"] -->|"REST + SSE (/api/*)"| SEC["WithSecurity 安全中间件 (Host / Origin / Token)"]
    SEC --> SRV["HTTP 与 SSE 桥接层 (internal/server)"]
    SRV -->|"静态资源托管"| EMB["go:embed 内嵌产物 (internal/ui)"]
    SRV -->|"执行 / 审批 / 回放"| RT["Web 沙箱装配层 (锁死 WorkDir，禁 Shell)"]
    RT -->|"EventBus 与 InteractionHandler"| CORE["github.com/flint-way/core"]
```

---

## 快速开始

```bash
# 1. 配置 .env
cat > .env <<'EOF'
BASE_URL=https://openrouter.ai/api/v1
API_KEY=sk-xxx
MODEL=your_default_model
MODELS=backup_model_1,backup_model_2
EOF

# 2. 启动 Web 工作台（默认 http://127.0.0.1:8080）
go run ./cmd/flintway-web
```

### 前端开发与构建

```bash
cd frontend
npm install
npm run dev      # 启动 Vite 热更新（:5173，自动代理 /api 到 :8080）
npm run build    # 类型检查并构建到 ../internal/ui/assets（供 go build 嵌入）
```

---

## 环境变量与接口概览

<details>
<summary><strong>点击展开环境变量配置与核心 API 端点</strong></summary>

### 环境变量

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | 监听地址（非环回且未设 `FLINTWAY_API_TOKEN` 时输出安全警告） |
| `PORT` | `8080` | 监听端口 |
| `FLINTWAY_API_TOKEN` | `""` | `/api/*` Bearer 鉴权令牌 |
| `FLINTWAY_ALLOWED_ORIGINS` | `""` | 逗号分隔的允许跨域 `Origin` 列表 |
| `ENABLE_RAG` | `0` | 设为 `1` 时后台异步初始化本地 RAG 知识库 |
| `HTTP_ALLOW_PRIVATE_NETWORK` | `0` | 仅限可信本地环境设为 `1` 以放开 SSRF 私网限制 |

### 核心端点

- `POST /api/chat/stream` · `POST /api/chat/queue` — SSE 流式对话与运行中插队引导
- `POST /api/confirm` · `POST /api/ask` · `POST /api/plan` — 人机协同审批响应
- `GET /api/dryrun` · `POST /api/dryrun/commit` · `POST /api/dryrun/discard` — 预演沙箱与验证提交
- `GET /api/checkpoints` · `POST /api/checkpoints/restore` · `POST /api/checkpoints/branch` — 时间旅行检查点
- `GET /api/replay/list` · `POST /api/replay/run` · `POST /api/replay/compare` — 反事实轨迹回放

完整协议与 `/v1/models` 发现规范见 [docs/API_CALL_SPEC.md](docs/API_CALL_SPEC.md)。

</details>

---

## 测试与验证

```bash
go vet ./...
go build ./...
go test ./... -count=1
```

## 路线图

- [x] 单色 React 19 工作台并通过 `go:embed` 零依赖嵌入
- [x] 严格 `WorkDir` 沙箱 + `WithSecurity` 中间件（`Host` / `Origin` / `FLINTWAY_API_TOKEN`）
- [x] 实时 Diff 预览、时间旅行检查点与反事实回放界面
- [ ] 多用户工作区隔离与 OIDC 登录适配
- [ ] Vite 分包按需加载优化首屏体积

## 参与贡献

欢迎提交 Issue 与 Pull Request！若修改了 `frontend/`，提交前请先执行 `npm run build` 并跑通 `go test ./... -count=1`。

## 开源协议

基于 [MIT License](LICENSE) 开源。

## Star History

<a href="https://star-history.com/#flint-way/web&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=flint-way/web&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=flint-way/web&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=flint-way/web&type=Date" />
  </picture>
</a>
