<div align="center">
  <img src="docs/hero.svg" alt="flintway web" width="100%" />

  <p>
    <strong>单一 Go 二进制的零破坏面浏览器问答与知识空间。</strong>
  </p>

  <p>
    <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="docs/API_CALL_SPEC.md">API 规范</a> · <a href="docs/DESIGN.md">设计文档</a>
  </p>
</div>

## 快速开始

需要 Go 1.27+。

```bash
cat > .env <<'EOF'
BASE_URL=<your-openai-compatible-endpoint>
API_KEY=sk-xxx
MODEL=your_default_model
MODELS=backup_model_1,backup_model_2
EOF

go run ./cmd/flintway-web
```

启动后默认监听 `127.0.0.1:8080`。也可使用多阶段 Alpine 镜像部署：

```bash
docker build -t flintway-web .
docker run --rm -p 8080:8080 \
  -e BASE_URL=<your-openai-compatible-endpoint> \
  -e API_KEY=sk-xxx \
  -e MODEL=your_default_model \
  -e FLINTWAY_API_TOKEN=change-me \
  flintway-web
```

## 核心能力

| 能力 | 说明 |
| :--- | :--- |
| **零破坏面问答工具集** | 仅装配只读与外部检索工具（`web_search`、带 SSRF 防护的 `web_fetch`、`search_knowledge`、`web_time`），彻底移除本地写文件、Shell 执行与 Git 操作。 |
| **全局持久 RAG 知识库** | 右侧工作台直接拖拽上传 PDF / Markdown / TXT 或粘贴笔记，跨会话共享；仅持久化纯文本 JSON（`knowledge.json`），支持 Embedding 与离线 **TF-IDF** 自动降级，并提供「优先查知识库」开关。 |
| **沙箱化 Artifact 预览** | 可折叠右侧工作台支持按类型筛选（网页 / 图表 / 表格 / 代码）、一键全屏与 CSV 下载；HTML / SVG / Mermaid 运行在严格 `sandbox="allow-scripts"` iframe 中，仅在产出可视化内容时自动展开。 |
| **纯前端离线导出分享** | 无需服务端快照存储，一键导出自包含单文件 `.html` 分享页（深浅主题、折叠思考过程、代码复制、打印样式）或 `.md`，支持隐藏思考过程与图片脱敏。 |
| **多模态与单二进制交付** | 支持全局拖拽与 `Ctrl+V` 粘贴截图/文档，内置纯 Go PDF 文本提取；React 19 前端通过 `go:embed` 嵌入单个 Go 二进制，附带非 root `Dockerfile`。 |

## 安全边界

| 防护层 | 实际约束 |
| :--- | :--- |
| **零本地副作用** | 默认 `readonly` 模式，不注册任何本地写文件、Shell 或 Git 工具，不暴露文件系统接口。 |
| **SSRF 防护** | `web_fetch` 默认拦截环回、链路本地及私网 IPv4/IPv6 地址（仅可信内网可通过 `HTTP_ALLOW_PRIVATE_NETWORK=1` 放开）。 |
| **iframe 沙箱隔离** | Artifact 预览严格限制为 `sandbox="allow-scripts"`（不含 `allow-same-origin`），隔离主站 Cookie 与 API 权限。 |
| **环回监听与鉴权** | 默认监听 `127.0.0.1:8080`；校验 `Host` / `Origin`，支持 `FLINTWAY_API_TOKEN` Bearer 鉴权。 |

## 常用配置

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HOST` / `PORT` | `127.0.0.1` / `8080` | 监听地址与端口（暴露非环回地址且未设 Token 时会输出安全警告） |
| `FLINTWAY_API_TOKEN` | `""` | `/api/*` Bearer 鉴权令牌 |
| `FLINTWAY_ALLOWED_ORIGINS` | `""` | 逗号分隔的允许跨域 `Origin` 列表 |
| `FLINTWAY_KB_FILE` | `<UserConfigDir>/flintway/knowledge.json` | 全局持久 RAG 知识库文件路径 |
| `RAG_FORCE_TFIDF` | `0` | 设为 `1` 强制离线 TF-IDF，不请求远端 Embeddings |
| `HTTP_ALLOW_PRIVATE_NETWORK` | `0` | 仅可信本地环境设为 `1` 以允许 `web_fetch` 访问私网地址 |

完整 REST / SSE 接口定义见 [API 调用规范](docs/API_CALL_SPEC.md)，定位与设计边界见 [设计文档](docs/DESIGN.md)。

## 开发与验证

```bash
go vet ./...
go build ./...
go test ./... -count=1

cd frontend && npm install && npm run build
```

## 开源协议

[MIT](LICENSE)
