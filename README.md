# Flintway Web (`github.com/flint-way/web`)

Standalone sandboxed Web workspace & REST/SSE server for Flintway, powered by [`github.com/flint-way/core`](https://github.com/flint-way/core).

## Run

```bash
go run ./cmd/flintway-web
```

Frontend source lives in `frontend/` (`cd frontend && npm install && npm run build` outputs to `internal/ui/assets`).