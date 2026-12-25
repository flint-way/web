<div align="center">
  <a href="https://github.com/flint-way/web">
    <img src="docs/hero.svg" alt="Flintway Web Hero Banner" width="100%" />
  </a>

  <p align="center">
    <strong>Flintway 极简、零破坏面浏览器问答与知识空间 —— React 19 前端通过 <code>go:embed</code> 编入单个 Go 二进制，内置全局持久 RAG 知识库、严格沙箱 Artifact 预览与纯前端离线 HTML/Markdown 导出分享。</strong>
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
| **`flint-way/web`** | 零破坏面 Web 问答与知识空间（**本仓库**） | [github.com/flint-way/web](https://github.com/flint-way/web) |
| **`flint-way/app`** | Wails v3 原生桌面工作站 | [github.com/flint-way/app](https://github.com/flint-way/app) |
| **`@flint-way/utils`** | 共享前端工具包（`../utils`） | 本地同级共享包 |

---

## 工作台能力

- **零破坏面问答工具集**：仅装配安全只读与外部检索工具（`web_search` 联网搜索、带 SSRF 防护的 `web_fetch` 网页正文阅读、`search_knowledge` 知识库检索、`web_time`），彻底移除本地写文件、Shell 执行与 Git 操作。
- **全局持久 RAG 知识库**：
  - 在右侧工作台「知识库」标签页直接拖拽上传 PDF / Markdown / TXT 或粘贴笔记，跨所有会话共享。
  - 仅持久化提取后的纯文本与元数据到轻量 JSON（`knowledge.json` / `FLINTWAY_KB_FILE`），不保留原始上传文件；重启自动重建内存索引。
  - 支持 OpenAI 兼容 Embedding，未配置 Key 时自动降级离线 **TF-IDF** 检索；默认由模型按需调用 `search_knowledge`，也可在输入框开启「优先查知识库」开关强制本轮注入。
- **多模态文档与图片输入**：支持全局拖拽与 `Ctrl+V` 粘贴截图/文件（基于 `@flint-way/utils` 提供 28×28 图片缩略图预览），内置纯 Go PDF/文本文档提取。
- **沙箱化 Artifact 预览窗**：
  - 右侧可折叠工作台支持按类型筛选（全部 / 网页 / 图表 / 表格 / 代码）、倒序下拉切换、一键全屏预览（`Esc` 退出）及表格 CSV / 文件下载。
  - HTML / SVG / Mermaid 在严格 `sandbox="allow-scripts"`（不含 `allow-same-origin`）iframe 中运行；桌面端仅在产出新的可视化内容时自动展开，普通代码块不打扰。
- **纯前端离线分享与导出**：
  - 无需服务端快照存储，一键导出**自包含单文件 `.html` 分享页**（深浅主题切换、思考过程折叠、代码复制、打印样式）或 **Markdown（`.md`）**，支持手动隐藏思考过程与图片。
- **单二进制与精简容器交付**：前端构建产物内嵌至 `internal/ui/assets/`（`go:embed`），提供多阶段非 root Alpine `Dockerfile`。

---

## 安全边界

**Flintway Web** 在 `internal/runtime/runtime.go` 与 `internal/server/middleware.go` 中以减法为核心固化安全边界：

| 防护层 | 实际约束 |
| :--- | :--- |
| **零本地副作用** | 默认 `readonly` 权限模式，不注册 `write_file` / `edit_file` / `delete_file` / `run_command` / `git_inspect`，移除 `/api/fs/*` 接口 |
| **SSRF 防护** | `web_fetch` 默认拦截环回、链路本地及私网 IPv4/IPv6 地址（仅可信内网可通过 `HTTP_ALLOW_PRIVATE_NETWORK=1` 放开） |
| **iframe 沙箱隔离** | Artifact 网页/SVG/Mermaid 预览严格限制为 `sandbox="allow-scripts"`，隔离主站 Cookie 与 API 权限 |
| **默认环回监听与鉴权** | 默认监听 `127.0.0.1:8080`；`WithSecurity` 校验 `Host` 与 `Origin`，支持 `FLINTWAY_API_TOKEN` Bearer 鉴权 |

---

## 系统架构

```mermaid
flowchart LR
    UI["浏览器前端 (React 19 + Vite 6 + @flint-way/utils)"] -->|"REST + SSE (/api/*)"| SEC["WithSecurity 安全中间件 (Host / Origin / Token)"]
    SEC --> SRV["HTTP 与 SSE 服务 (internal/server)"]
    SRV -->|"静态资源托管"| EMB["go:embed 内嵌产物 (internal/ui)"]
    SRV -->|"持久化提取文本"| KB["knowledge.json (全局 RAG 知识库)"]
    SRV -->|"流式对话与工具调用"| RT["零破坏面运行时 (WebSearch / WebFetch / SearchKnowledge)"]
    RT -->|"进程内 SDK 调用"| CORE["github.com/flint-way/core"]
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

### Docker 部署

```bash
docker build -t flintway-web .
docker run --rm -p 8080:8080 \
  -e BASE_URL=https://openrouter.ai/api/v1 \
  -e API_KEY=sk-xxx \
  -e MODEL=your_default_model \
  -e FLINTWAY_API_TOKEN=change-me \
  flintway-web
```

### 前端开发与构建

```bash
cd frontend
npm install
npm run dev      # 启动 Vite 热更新（:5173，自动代理 /api 到 :8080）
npm run build    # 类型检查并构建到 ../internal/ui/assets（供 go build 嵌入）
```

> **关于 `@flint-way/utils`**：本地多仓库同级目录开发时，`frontend/package.json` 使用 `"@flint-way/utils": "file:../../utils"`；若在独立 CI 或仅包含 `web/` 上下文的 Docker 中构建，请改为 Git Tag 或 npm Registry 版本。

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
| `FLINTWAY_KB_FILE` | `<UserConfigDir>/flintway/knowledge.json` | 全局持久 RAG 知识库 JSON 文件路径 |
| `RAG_FORCE_TFIDF` | `0` | 设为 `1` 时强制使用离线 TF-IDF，不请求 `/v1/embeddings` |
| `HTTP_ALLOW_PRIVATE_NETWORK` | `0` | 仅限可信本地环境设为 `1` 以放开 `web_fetch` 访问私网地址 |

### 核心端点

- `POST /api/chat/stream` — SSE 流式对话（支持 `message`、`attachments` 与 `use_knowledge`）
- `POST /api/upload` — 图片与文档（PDF / MD / TXT）上传及纯文本提取
- `GET /api/knowledge` · `POST /api/knowledge/upload` · `POST /api/knowledge/text` · `POST /api/knowledge/search` · `DELETE /api/knowledge/{id}` — 全局持久知识库管理与检索测试
- `GET /api/sessions` · `GET /api/sessions/{id}/messages` · `GET /api/sessions/{id}/export` — 会话管理与 Markdown 导出（支持 `?hide_reasoning=1&hide_images=1`）
- `GET /api/models` · `POST /api/models` — 模型配置与故障转移分组

</details>

---

## 测试与验证

```bash
go vet ./...
go build ./...
go test ./... -count=1
cd frontend && npm run build
```

## 路线图

- [x] 零破坏面问答工具集（`web_search`、`web_fetch`、`search_knowledge`、纯 Go PDF 文本提取）
- [x] 全局持久 RAG 知识库（纯文本 JSON 持久化 + 右侧管理面板 + 输入框优先检索开关）
- [x] 沙箱化 Artifact 预览窗（`allow-scripts`、分类筛选、一键全屏、可视化内容桌面端自动展开）
- [x] 基于 `@flint-way/utils` 的纯前端离线 HTML 分享页与 Markdown 导出
- [x] 移动端响应式抽屉布局与多阶段 `Dockerfile`
- [ ] 对话内知识库来源引用高亮与快捷提示词模板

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
