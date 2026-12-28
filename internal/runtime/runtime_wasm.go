//go:build js && wasm

package runtime

import (
	"context"
	"io"
	"net/http"
	"sync"
	"time"

	agent2 "github.com/flint-way/core/agent"
	"github.com/flint-way/core/memory"
	"github.com/flint-way/core/tool"
)

// wasmContextRoundTripper 包装 Go js/wasm 默认 Transport：
// Go stdlib roundtrip_js.go 仅在等待响应头阶段监听 req.Context().Done()，
// 一旦进入 streamReader.Read() 阶段便不再响应 ctx 取消。
// 此包装器在 ctx 取消时主动 Close 响应体（触发 JS ReadableStream.cancel()），
// 让 chat.stop 与 Steer 能够毫秒级中断进行中的 SSE 流。
type wasmContextRoundTripper struct {
	base http.RoundTripper
}

func (rt *wasmContextRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	base := rt.base
	if base == nil {
		base = http.DefaultTransport
	}
	resp, err := base.RoundTrip(req)
	if err != nil || resp == nil || resp.Body == nil {
		return resp, err
	}
	resp.Body = newCtxAbortBody(req.Context(), resp.Body)
	return resp, nil
}

type ctxAbortBody struct {
	ctx       context.Context
	raw       io.ReadCloser
	closeOnce sync.Once
	doneCh    chan struct{}
}

func newCtxAbortBody(ctx context.Context, raw io.ReadCloser) io.ReadCloser {
	b := &ctxAbortBody{
		ctx:    ctx,
		raw:    raw,
		doneCh: make(chan struct{}),
	}
	if ctx != nil {
		go func() {
			select {
			case <-ctx.Done():
				_ = b.Close()
			case <-b.doneCh:
			}
		}()
	}
	return b
}

func (b *ctxAbortBody) Read(p []byte) (int, error) {
	if b.ctx != nil && b.ctx.Err() != nil {
		_ = b.Close()
		return 0, b.ctx.Err()
	}
	type readResult struct {
		n   int
		err error
	}
	ch := make(chan readResult, 1)
	go func() {
		n, err := b.raw.Read(p)
		ch <- readResult{n: n, err: err}
	}()
	if b.ctx == nil {
		r := <-ch
		return r.n, r.err
	}
	select {
	case <-b.ctx.Done():
		_ = b.Close()
		return 0, b.ctx.Err()
	case r := <-ch:
		if b.ctx.Err() != nil {
			return r.n, b.ctx.Err()
		}
		return r.n, r.err
	}
}

func (b *ctxAbortBody) Close() error {
	var err error
	b.closeOnce.Do(func() {
		close(b.doneCh)
		err = b.raw.Close()
	})
	return err
}

// NewAgent 在浏览器 js/wasm 沙箱环境中构造只读零磁盘 IO 的 Agent 实例。
func NewAgent(_ context.Context, opts Options) (*agent2.Agent, error) {
	ag := agent2.NewAgent()
	ag.Profile = "web"
	_ = ag.SetPermissionMode(agent2.PermissionReadOnly)
	_ = ag.SetSystemPrompt(defaultWebSystemPrompt)

	ag.Client = &http.Client{
		Timeout:   120 * time.Second,
		Transport: &wasmContextRoundTripper{base: http.DefaultTransport},
	}

	ag.EnableFileMentions = false
	ag.DisableTrace = true
	ag.AuditLogPath = ""

	if opts.WorkDir != "" {
		ag.WorkDir = opts.WorkDir
	}

	if opts.EnableMemory {
		ag.MemoryStore = memory.NewInMemoryMemoryStore()
		ag.EnableMemory = true
	}

	ag.RAGStore = memory.NewRAGStore(nil)
	SyncRAGEmbedder(ag, GetWebToolSettings().RAGForceTFIDF)

	safeWebTools := []tool.Tool{
		&WebTimeTool{},
		&WebSearchTool{},
		&WebFetchTool{AllowPrivateNetwork: false},
		&WebKnowledgeSearchTool{Agent: ag},
		agent2.NewUpdateStepsTool(ag),
		agent2.NewTodoWriteTool(ag),
		agent2.NewAskUserTool(ag),
	}
	for _, t := range safeWebTools {
		_ = ag.Register(t)
	}

	ag.EnableModelFailover(60 * time.Second)
	return ag, nil
}
