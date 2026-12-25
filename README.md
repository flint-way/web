<p align="center">
  <img src="frontend/public/brand.svg" width="64" height="64" alt="Flintway Logo" />
</p>

<h1 align="center">Flintway Web</h1>

<p align="center">
  <strong>Sandboxed browser workspace & REST/SSE server for Flintway — monochrome React 19 UI embedded into a single Go binary.</strong>
</p>

---

## Flintway Ecosystem

| Repository | Role | Link |
| :--- | :--- | :--- |
| **`flint-way/core`** | Pure Go agent kernel & SDK | [github.com/flint-way/core](https://github.com/flint-way/core) |
| **`flint-way/cli`** | Standalone terminal REPL & CLI | [github.com/flint-way/cli](https://github.com/flint-way/cli) |
| **`flint-way/web`** | Sandboxed Web workspace (this repo) | [github.com/flint-way/web](https://github.com/flint-way/web) |
| **`flint-way/app`** | Native Wails v3 desktop application | [github.com/flint-way/app](https://github.com/flint-way/app) |

---

## Security Boundary (Web Sandboxing)

Unlike the CLI and Desktop apps, **Flintway Web** enforces a strict sandbox at assembly time in `internal/runtime/runtime.go`:
- **Workspace-Locked Filesystem**: `sandbox.Unrestricted = false` — file reads/writes are confined to `WorkDir`.
- **No Shell or OS Host Tools**: `AllowShell = false`, no `sys_inspect` / `clipboard` / `open_target` / background shell tasks, and no shell `hooks.json` execution.
- **HTTP Security Middleware**: `WithSecurity` enforces loopback `Host` & `Origin` checks by default; non-loopback `HOST` bindings support `FLINTWAY_API_TOKEN` Bearer auth and `FLINTWAY_ALLOWED_ORIGINS`.

---

## Quick Start

```bash
# 1. Configure .env
cat > .env <<'EOF'
BASE_URL=https://openrouter.ai/api/v1
API_KEY=sk-xxx
MODEL=your_default_model
EOF

# 2. Start Web UI (defaults to http://127.0.0.1:8080)
go run ./cmd/flintway-web
```

### Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | Listen host (`0.0.0.0` triggers security warning if `FLINTWAY_API_TOKEN` is unset) |
| `PORT` | `8080` | Listen port |
| `FLINTWAY_API_TOKEN` | `""` | Optional Bearer token for `/api/*` when exposed beyond loopback |
| `FLINTWAY_ALLOWED_ORIGINS` | `""` | Comma-separated allowed CORS/Origin origins |
| `ENABLE_RAG` | `0` | Set `1` to asynchronously initialize local RAG knowledge base |

## Frontend Development

The embedded UI lives in `frontend/` (React 19 + Vite 6 + Tailwind 4 + Radix) and compiles into `internal/ui/assets/` via `go:embed`.

```bash
cd frontend
npm install
npm run dev      # Vite dev server on :5173 (proxies /api to :8080)
npm run build    # Type-check & build into ../internal/ui/assets
```

API contract details: [docs/API_CALL_SPEC.md](docs/API_CALL_SPEC.md).

## Verification

```bash
go vet ./...
go build ./...
go test ./... -count=1
```