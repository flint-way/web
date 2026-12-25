<div align="center">
  <a href="https://github.com/flint-way/web">
    <img src="docs/hero.svg" alt="Flintway Web Hero Banner" width="100%" />
  </a>

  <p align="center">
    <strong>Minimalist, zero-side-effect browser Q&amp;A and knowledge space for Flintway — React 19 UI compiled into a single Go binary with global persistent RAG knowledge base, sandboxed Artifact preview, and pure-frontend offline HTML/Markdown export.</strong>
  </p>

  <p align="center">
    <a href="https://go.dev/"><img src="https://img.shields.io/badge/Go-1.27+-18181b?style=flat-square&logo=go&logoColor=white" alt="Go 1.27+" /></a>
    <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19-18181b?style=flat-square&logo=react&logoColor=white" alt="React 19" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="MIT License" /></a>
    <a href="https://github.com/flint-way/core"><img src="https://img.shields.io/badge/Core-flint--way%2Fcore-18181b?style=flat-square" alt="Powered by flint-way/core" /></a>
    <a href="https://github.com/flint-way/web/stargazers"><img src="https://img.shields.io/github/stars/flint-way/web?style=flat-square&color=18181b&labelColor=27272a" alt="GitHub Stars" /></a>
  </p>

  <p align="center">
    <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a>
  </p>

  <p align="center">
    <a href="#workbench-features">Workbench</a> ·
    <a href="#security-boundary">Security Boundary</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#roadmap">Roadmap</a>
  </p>
</div>

---

## Flintway Ecosystem

| Repository | Role | Link |
| :--- | :--- | :--- |
| **`flint-way/core`** | Pure Go agent kernel & SDK | [github.com/flint-way/core](https://github.com/flint-way/core) |
| **`flint-way/cli`** | Standalone terminal REPL & CLI | [github.com/flint-way/cli](https://github.com/flint-way/cli) |
| **`flint-way/web`** | Zero-side-effect Web Q&A & knowledge space (**this repo**) | [github.com/flint-way/web](https://github.com/flint-way/web) |
| **`flint-way/app`** | Native Wails v3 desktop application | [github.com/flint-way/app](https://github.com/flint-way/app) |
| **`@flint-way/utils`** | Shared frontend utilities (`../utils`) | Local workspace package |

---

## Workbench Features

- **Zero-Side-Effect Q&A Toolset**: Only read-only and external retrieval tools are registered (`web_search`, `web_fetch` with SSRF protection, `search_knowledge`, `web_time`). Local file writes, Shell execution, and Git operations are completely removed.
- **Global Persistent RAG Knowledge Base**:
  - Upload PDF, Markdown, TXT, or paste notes directly in the right-hand **Knowledge Base** tab across all sessions.
  - Persists only extracted plain text and metadata to a lightweight JSON file (`knowledge.json` / `FLINTWAY_KB_FILE`) without storing raw upload binaries on disk; automatically rebuilds the in-memory index on restart.
  - Supports OpenAI-compatible Embeddings with automatic offline **TF-IDF** fallback. Models call `search_knowledge` on demand by default, or toggle **Priority KB** in the composer to force retrieval injection.
- **Multimodal Document & Image Input**: Drag-and-drop or `Ctrl+V` paste screenshots and files (with inline 28×28 image thumbnail previews via `@flint-way/utils`) plus pure-Go PDF/text extraction.
- **Sandboxed Artifact Preview**:
  - Collapsible right-hand **Artifact** pane with type filters (`All` / `Web` / `Diagram` / `Table` / `Code`), reverse-chronological switcher, fullscreen preview (`Esc` to exit), and CSV/file download.
  - Renders HTML, SVG, and Mermaid inside strict `sandbox="allow-scripts"` iframes (no `allow-same-origin`), and auto-opens on desktop only when new visual artifacts are produced.
- **Pure-Frontend Offline Sharing & Export**:
  - Zero server-side share snapshots — export any conversation as a **self-contained single-file `.html` share page** (light/dark toggle, collapsible reasoning, code copy buttons, print styles) or **Markdown (`.md`)**, with toggles to hide reasoning or images.
- **Single Binary & Minimal Docker Deployment**: Frontend assets compile into `internal/ui/assets/` and embed via `go:embed`; multi-stage `Dockerfile` produces a non-root Alpine image.

---

## Security Boundary

**Flintway Web** is hardened by subtraction in `internal/runtime/runtime.go` and `internal/server/middleware.go`:

| Layer | Enforcement |
| :--- | :--- |
| **Zero Local Side Effects** | `readonly` permission mode; no `write_file`, `edit_file`, `delete_file`, `run_command`, `git_inspect`, or `/api/fs/*` endpoints |
| **SSRF Protection** | `web_fetch` blocks loopback, link-local, and private RFC1918/IPv6 ranges by default (override only via `HTTP_ALLOW_PRIVATE_NETWORK=1`) |
| **Iframe Isolation** | Artifact HTML/SVG/Mermaid previews run in `sandbox="allow-scripts"` without `allow-same-origin` |
| **Loopback-First Server** | Listens on `127.0.0.1:8080` by default; `WithSecurity` enforces `Host`/`Origin` checks and optional `FLINTWAY_API_TOKEN` Bearer auth |

---

## Architecture

```mermaid
flowchart LR
    UI["Browser UI (React 19 + Vite 6 + @flint-way/utils)"] -->|"REST + SSE (/api/*)"| SEC["WithSecurity Middleware (Host / Origin / Token)"]
    SEC --> SRV["HTTP & SSE Server (internal/server)"]
    SRV -->|"Serve Embedded Assets"| EMB["go:embed Assets (internal/ui)"]
    SRV -->|"Persist Extracted Text"| KB["knowledge.json (Global RAG Store)"]
    SRV -->|"Stream Chat & Tools"| RT["Zero-Side-Effect Runtime (WebSearch / WebFetch / SearchKnowledge)"]
    RT -->|"In-Process SDK"| CORE["github.com/flint-way/core"]
```

---

## Quick Start

```bash
# 1. Configure .env
cat > .env <<'EOF'
BASE_URL=https://openrouter.ai/api/v1
API_KEY=sk-xxx
MODEL=your_default_model
MODELS=backup_model_1,backup_model_2
EOF

# 2. Run Web workspace (default: http://127.0.0.1:8080)
go run ./cmd/flintway-web
```

### Docker

```bash
docker build -t flintway-web .
docker run --rm -p 8080:8080 \
  -e BASE_URL=https://openrouter.ai/api/v1 \
  -e API_KEY=sk-xxx \
  -e MODEL=your_default_model \
  -e FLINTWAY_API_TOKEN=change-me \
  flintway-web
```

### Frontend Development

```bash
cd frontend
npm install
npm run dev      # Vite dev server on :5173 (proxies /api to :8080)
npm run build    # Type-check & build into ../internal/ui/assets before `go build`
```

> **Note on `@flint-way/utils`**: Local multi-repo development resolves `"@flint-way/utils": "file:../../utils"`. For standalone Docker or CI builds where `../utils` is outside the build context, point `@flint-way/utils` in `frontend/package.json` to a Git tag or npm registry package.

---

## Configuration & API Reference

<details>
<summary><strong>Click to expand environment variables &amp; key API endpoints</strong></summary>

### Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | Listen host (`0.0.0.0` logs a warning if `FLINTWAY_API_TOKEN` is unset) |
| `PORT` | `8080` | Listen port |
| `FLINTWAY_API_TOKEN` | `""` | Optional Bearer token required for `/api/*` requests |
| `FLINTWAY_ALLOWED_ORIGINS` | `""` | Comma-separated allowed `Origin` values for remote access |
| `FLINTWAY_KB_FILE` | `<UserConfigDir>/flintway/knowledge.json` | Persisted global RAG knowledge base JSON path |
| `RAG_FORCE_TFIDF` | `0` | Set `1` to force offline TF-IDF retrieval without calling `/v1/embeddings` |
| `HTTP_ALLOW_PRIVATE_NETWORK` | `0` | Set `1` only in trusted local environments to allow `web_fetch` on private IPs |

### Selected Endpoints

- `POST /api/chat/stream` — SSE streaming chat (accepts `message`, `attachments`, and `use_knowledge`)
- `POST /api/upload` — Multimodal image & document (PDF / MD / TXT) upload and text extraction
- `GET /api/knowledge` · `POST /api/knowledge/upload` · `POST /api/knowledge/text` · `POST /api/knowledge/search` · `DELETE /api/knowledge/{id}` — Global persistent RAG knowledge base management
- `GET /api/sessions` · `GET /api/sessions/{id}/messages` · `GET /api/sessions/{id}/export` — Session history & Markdown export (`?hide_reasoning=1&hide_images=1`)
- `GET /api/models` · `POST /api/models` — Model configuration & failover groups

</details>

---

## Verification

```bash
go vet ./...
go build ./...
go test ./... -count=1
cd frontend && npm run build
```

## Roadmap

- [x] Zero-side-effect Q&A toolset (`web_search`, `web_fetch`, `search_knowledge`, pure-Go PDF extraction)
- [x] Global persistent RAG knowledge base (JSON text store + right-pane manager + composer toggle)
- [x] Sandboxed Artifact preview (`allow-scripts`, type filters, fullscreen, desktop auto-open for visual outputs)
- [x] Pure-frontend offline HTML share page & Markdown export via `@flint-way/utils`
- [x] Responsive mobile layout & multi-stage `Dockerfile`
- [ ] In-message knowledge citation highlights & prompt templates

## Contributing

Issues and Pull Requests are welcome! If you modify `frontend/`, please run `npm run build` and `go test ./... -count=1` before submitting.

## License

Licensed under the [MIT License](LICENSE).

## Star History

<a href="https://star-history.com/#flint-way/web&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=flint-way/web&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=flint-way/web&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=flint-way/web&type=Date" />
  </picture>
</a>
