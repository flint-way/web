<div align="center">
  <a href="https://github.com/flint-way/web">
    <img src="docs/hero.svg" alt="Flintway Web Hero Banner" width="100%" />
  </a>

  <p align="center">
    <strong>Sandboxed browser workspace &amp; REST/SSE server for Flintway — monochrome React 19 UI compiled into a single Go binary with strict WorkDir isolation and HTTP security middleware.</strong>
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
| **`flint-way/web`** | Sandboxed Web workspace (**this repo**) | [github.com/flint-way/web](https://github.com/flint-way/web) |
| **`flint-way/app`** | Native Wails v3 desktop application | [github.com/flint-way/app](https://github.com/flint-way/app) |

---

## Workbench Features

- **Monochrome Dark & Light UI**: High-contrast neutral zinc/obsidian palette (`#09090b` / `#fafafa`) built with React 19, Vite 6, Tailwind CSS 4, and Radix UI — keeping focus on code, diffs, and the single warm amber Flintway spark.
- **Zero-Dependency Single Binary**: Frontend assets are compiled into `internal/ui/assets/` and embedded via `go:embed` (`embed.FS`). No Node.js runtime needed in production.
- **Full Agentic Workbench**:
  - **Chat & HITL Approvals**: Real-time SSE streaming, `@file` mentions, `/` quick commands, `Ctrl+Shift+P` command palette, inline L1/L2 tool approval, plan approval, and structured `ask_user` prompts.
  - **Time-Travel & Dry-Run**: Stage file edits, inspect unified diffs, commit with `.flintway/verify.json` auto-rollback, and restore or branch from any turn checkpoint.
  - **Counterfactual Trace Replay**: Re-run recorded traces with alternative models or prompts and inspect side-by-side `DiffReplays` metrics right in the workbench.
  - **Observability & Governance**: Live token/cache/cost breakdown, tool risk permissions panel, model failover router status, and local RAG knowledge management.

---

## Security Boundary

**Flintway Web** is deliberately hardened at assembly time in `internal/runtime/runtime.go` and `internal/server/middleware.go`:

| Layer | Enforcement |
| :--- | :--- |
| **Filesystem Sandbox** | `sandbox.Unrestricted = false` — all reads, writes, and searches are strictly confined to `WorkDir` |
| **No Shell / OS Tools** | `AllowShell = false`; host-only tools (`sys_inspect`, `clipboard`, `open_target`, background shell tasks) and shell `hooks.json` are never registered |
| **Loopback-First Server** | Listens on `127.0.0.1:8080` by default; `WithSecurity` blocks DNS-rebinding `Host` headers and cross-site `Origin` requests |
| **Non-Loopback Auth** | Binding `HOST=0.0.0.0` supports `FLINTWAY_API_TOKEN` Bearer auth and `FLINTWAY_ALLOWED_ORIGINS` allowlisting, plus `SIGINT`/`SIGTERM` graceful shutdown |

---

## Architecture

```mermaid
flowchart LR
    UI["Browser UI (React 19 + Vite 6 + Tailwind 4)"] -->|"REST + SSE (/api/*)"| SEC["WithSecurity Middleware (Host / Origin / Bearer Token)"]
    SEC --> SRV["HTTP & SSE Bridge (internal/server)"]
    SRV -->|"Serve Embedded Assets"| EMB["go:embed Assets (internal/ui)"]
    SRV -->|"Run / Confirm / Replay"| RT["Sandboxed Web Runtime (Locked WorkDir, No Shell)"]
    RT -->|"EventBus & InteractionHandler"| CORE["github.com/flint-way/core"]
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

### Frontend Development

```bash
cd frontend
npm install
npm run dev      # Vite dev server on :5173 (proxies /api to :8080)
npm run build    # Type-check & build into ../internal/ui/assets before `go build`
```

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
| `ENABLE_RAG` | `0` | Set `1` to asynchronously initialize local RAG knowledge base |
| `HTTP_ALLOW_PRIVATE_NETWORK` | `0` | Set `1` only in trusted local environments to allow SSRF private-IP HTTP requests |

### Selected Endpoints

- `POST /api/chat/stream` · `POST /api/chat/queue` — SSE streaming execution and mid-run queue injection
- `POST /api/confirm` · `POST /api/ask` · `POST /api/plan` — Synchronous HITL approval responses
- `GET /api/dryrun` · `POST /api/dryrun/commit` · `POST /api/dryrun/discard` — Dry-Run & verified commit
- `GET /api/checkpoints` · `POST /api/checkpoints/restore` · `POST /api/checkpoints/branch` — Time-travel state management
- `GET /api/replay/list` · `POST /api/replay/run` · `POST /api/replay/compare` — Counterfactual trace replay

Full API & `/v1/models` discovery spec: [docs/API_CALL_SPEC.md](docs/API_CALL_SPEC.md).

</details>

---

## Verification

```bash
go vet ./...
go build ./...
go test ./... -count=1
```

## Roadmap

- [x] Monochrome React 19 workbench embedded via `go:embed`
- [x] Strict `WorkDir` sandbox + `WithSecurity` middleware (`Host` / `Origin` / `FLINTWAY_API_TOKEN`)
- [x] Live Diff Preview, Time-Travel Checkpoints & Counterfactual Replay UI
- [ ] Multi-user workspace isolation & OIDC login adapter
- [ ] Code-split Vite chunks for faster cold loads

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
