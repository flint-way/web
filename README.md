<div align="center">
  <img src="docs/hero.svg" alt="flintway web" width="100%" />

  <p>
    <strong>No install, no backend to deploy — open your browser and meet an agent that asks first, reaches out on its own, and lets you interrupt anytime.</strong>
  </p>

  <p>
    <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a> · <a href="https://github.com/flint-way/core">core kernel</a> · <a href="docs/DESIGN.md">Design doc</a>
  </p>
</div>

Most web agents drag a server behind them: something to deploy, something to operate, and your keys and conversations pass through it. flint-way/web takes the other path — the [core kernel](https://github.com/flint-way/core) is compiled to WebAssembly and runs **entirely in your browser**. No backend. Drop the static files on any host, model APIs are called directly from the browser, and your data lives in local IndexedDB.

![UI](docs/ui.svg)

## Sound familiar?

- You want to try an agent, but first: install things, start services, configure everything — enthusiasm dies in deployment
- Your request is still fuzzy, but the agent is already charging ahead — in the wrong direction
- It went off track and all you can do is wait, or brutally refresh the page
- It generated an HTML page or a Markdown doc, and you have to copy it elsewhere just to look at it
- Your conversations and API key sit on someone else's server, and that never quite feels right

## What it does

### ❓ Asks first, acts second
Flip on "Ask before doing" and it won't just start. It breaks your vague request into open decisions, then asks one question at a time — with options, plain-language term explanations, and why it's asking. At the end you get a requirements brief and an implementation plan; nothing runs until you approve. Impatient? Hit "Just do it" anytime.

### 📣 It reaches out to you
Scheduled and event-driven proactive wake-ups with disturbance gating: quiet hours, minimum intervals, content dedup. When it has something worth saying, the message lands right in your chat stream — and with notification permission granted, as a system notification too.

### 🖐️ Interrupt anytime
Stop mid-generation, steer with a follow-up, or preempt and redirect — no waiting for it to finish. Tool calls and plan changes pop approval cards; you decide.

### 👁️ Generated means previewable
Markdown, HTML, SVG, Mermaid and code blocks become preview cards automatically; click to open the side pane. HTML runs in a sandboxed iframe — its scripts can't touch your page or your data.

### 🔒 Nothing leaves the browser
Sessions, knowledge and proactive messages live in local IndexedDB. Your model key stays local and the browser talks to model APIs directly. No account, no backend, no middleman.

### 🧠 Local knowledge base
Drag in PDFs, Markdown or text files, or paste notes. Shared across sessions, with embedding search and an offline TF-IDF fallback.

## Architecture

![Architecture](docs/architecture.svg)

The React UI talks through a wasm bridge to the core kernel (interview / proactive / agent / provider) compiled into the browser. Model APIs are called directly; persistence is IndexedDB. The repo also keeps an optional Go server mode as a compatibility fallback, but that's not the point — **the browser is the entire runtime**.

## Quick start

Requires Go 1.27+ and Node.js.

```bash
cd frontend
npm install
node scripts/build-wasm.mjs   # compile the core kernel to public/flintway.wasm
npm run dev                    # local development
```

Production is pure static hosting:

```bash
cd frontend
node scripts/build-wasm.mjs
npm run build                  # output in dist/ — host it anywhere static
```

Open the page, enter your model API endpoint and key in settings (stored locally only), and start chatting.

> Optional compatibility mode: the repo retains a Go server compatibility layer (`internal/server`) for scenarios that need a server-side proxy. The default and recommended form is always browser wasm.

## Who it's for / not for

**For**: anyone who wants a zero-deployment agent, people who want data to stay on their machine, beginners who benefit from guided requirement interviews, developers embedding an agent into a static site.

**Not for**: background operation or push after the page closes (that's the desktop app's job), multi-user team products with accounts, or heavy coding tasks needing local file/shell tools (the web toolset is deliberately read-only, zero blast radius).

## Known limitations

Stated plainly:

- **wasm size**: the kernel bundles three model SDKs — about 60MB of wasm (~11MB gzipped). First load pays the download and compile; afterwards the browser cache handles it. Slimming (splitting core providers per vendor) is planned.
- **Proactive boundary**: triggers only run while the page is open; closing it stops everything, with no background push. That's inherent to a pure-browser form.
- **Refresh recovery**: interview cards don't auto-restore after refresh yet (progress is persisted; restore logic pending); proactive history doesn't reappear after refresh.
- **Preview details**: inline previews have a fixed height with internal scrolling; preview cards are extracted from assistant content only.

## Development

```bash
go vet ./...
go test ./internal/...
GOOS=js GOARCH=wasm go build ./wasm
cd frontend && npx tsc -b && npm run build
```

## License

[MIT](LICENSE)
