<div align="center">
  <img src="docs/hero.svg" alt="flintway web" width="100%" />

  <p>
    <strong>A zero-blast-radius browser Q&amp;A and knowledge workspace in a single Go binary.</strong>
  </p>

  <p>
    <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> · <a href="docs/API_CALL_SPEC.md">API Spec</a> · <a href="docs/DESIGN.md">Design</a>
  </p>
</div>

## Quick Start

Requires Go 1.27+.

```bash
cat > .env <<'EOF'
BASE_URL=<your-openai-compatible-endpoint>
API_KEY=sk-xxx
MODEL=your_default_model
MODELS=backup_model_1,backup_model_2
EOF

go run ./cmd/flintway-web
```

Listens on `127.0.0.1:8080` by default. Or run with Docker:

```bash
docker build -t flintway-web .
docker run --rm -p 8080:8080 \
  -e BASE_URL=<your-openai-compatible-endpoint> \
  -e API_KEY=sk-xxx \
  -e MODEL=your_default_model \
  -e FLINTWAY_API_TOKEN=change-me \
  flintway-web
```

## Capabilities

| Capability | Details |
| :--- | :--- |
| **Zero-Blast-Radius Toolset** | Ships only read-only and external retrieval tools (`web_search`, SSRF-guarded `web_fetch`, `search_knowledge`, `web_time`) with zero local file writes, shell execution, or Git access. |
| **Persistent RAG Knowledge Base** | Drag-and-drop PDF / Markdown / TXT or paste notes in the right workbench to share across sessions. Persists extracted text to `knowledge.json`, supports OpenAI-compatible embeddings with automatic offline **TF-IDF** fallback, and offers a "KB Priority" toggle. |
| **Sandboxed Artifact Preview** | Collapsible right pane with type filters (Web / Charts / Tables / Code), fullscreen mode, and CSV/file download. HTML / SVG / Mermaid render inside a strict `sandbox="allow-scripts"` iframe and auto-open only for visual output. |
| **Offline Single-File Export** | Export conversations purely on the client as a self-contained `.html` share page (light/dark theme, collapsible reasoning, code copy, print styles) or `.md`, with toggles to hide reasoning and images. |
| **Multimodal & Single Binary** | Drag-and-drop or `Ctrl+V` images and documents with pure-Go PDF extraction. React 19 UI is embedded via `go:embed` into a single Go binary alongside a non-root multi-stage `Dockerfile`. |

## Security Boundaries

| Layer | Enforcement |
| :--- | :--- |
| **No Local Side-Effects** | Runs in `readonly` mode; local write/edit/delete, shell, Git tools, and filesystem APIs are removed. |
| **SSRF Protection** | `web_fetch` blocks loopback, link-local, and private IPv4/IPv6 ranges by default (`HTTP_ALLOW_PRIVATE_NETWORK=1` for trusted LANs). |
| **Iframe Isolation** | Artifact previews enforce `sandbox="allow-scripts"` without `allow-same-origin`, isolating cookies and host APIs. |
| **Loopback & Auth** | Binds to `127.0.0.1:8080` by default; enforces `Host` / `Origin` checks and optional `FLINTWAY_API_TOKEN` Bearer auth. |

## Configuration

| Env Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` / `PORT` | `127.0.0.1` / `8080` | Bind address and port (warns if non-loopback without token) |
| `FLINTWAY_API_TOKEN` | `""` | Bearer token protecting `/api/*` |
| `FLINTWAY_ALLOWED_ORIGINS` | `""` | Comma-separated allowed CORS `Origin` list |
| `FLINTWAY_KB_FILE` | `<UserConfigDir>/flintway/knowledge.json` | Persistent global RAG knowledge file path |
| `RAG_FORCE_TFIDF` | `0` | Set to `1` to force offline TF-IDF without calling `/v1/embeddings` |
| `HTTP_ALLOW_PRIVATE_NETWORK` | `0` | Set to `1` only in trusted local environments to allow private-IP fetches |

See [API Call Spec](docs/API_CALL_SPEC.md) for REST/SSE endpoints and [Design](docs/DESIGN.md) for architecture boundaries.

## Development

```bash
go vet ./...
go build ./...
go test ./... -count=1

cd frontend && npm install && npm run build
```

## License

[MIT](LICENSE)
