//go:build js && wasm

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"strings"
	"sync"
	"sync/atomic"

	agent2 "github.com/flint-way/core/agent"
	"github.com/flint-way/core/memory"
	"github.com/flint-way/web/internal/interaction"
	"github.com/flint-way/web/internal/runtime"
)

type kbDocument struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Mime      string `json:"mime"`
	SizeBytes int64  `json:"size_bytes"`
	Chars     int    `json:"chars"`
	Chunks    int    `json:"chunks"`
	CreatedAt string `json:"created_at"`
	Text      string `json:"text,omitempty"`
}

type kbDocumentSummary struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Mime      string `json:"mime"`
	SizeBytes int64  `json:"size_bytes"`
	Chars     int    `json:"chars"`
	Chunks    int    `json:"chunks"`
	CreatedAt string `json:"created_at"`
	Preview   string `json:"preview,omitempty"`
}

type initPayload struct {
	Sessions      []*memory.Session           `json:"sessions"`
	ArchivedIDs   []string                    `json:"archivedIds"`
	KnowledgeDocs []kbDocument                `json:"knowledgeDocs"`
	ModelStore    *agent2.ModelStoreData      `json:"modelStore"`
	SystemPrompt  *string                     `json:"systemPrompt"`
	Settings      *runtime.WebRuntimeSettings `json:"settings"`
	// 交互兼容水合（前端 IndexedDB 回注；缺省则内存存储，见 interaction.go）
	Interviews        json.RawMessage `json:"interviews"`
	ProactiveMessages json.RawMessage `json:"proactiveMessages"`
	ProactiveConfig   json.RawMessage `json:"proactiveConfig"`
}

type activeStreamRun struct {
	runner *agent2.Agent
	cancel context.CancelFunc
}

type wasmBridge struct {
	agent *agent2.Agent

	kbMu   sync.RWMutex
	kbDocs []kbDocument

	sessMu       sync.Mutex
	sessArchived map[string]bool

	confirmMu     sync.Mutex
	askUsers      map[string]chan agent2.AskUserResponse
	confirms      map[string]confirmEntry
	planApprovals map[string]chan planDecision
	confirmID     atomic.Uint64

	// 交互兼容共享层服务（interview/proactive，见 interaction.go）
	interviewSvc    *interaction.InterviewService
	proactiveSvc    *interaction.ProactiveService
	proactiveCancel context.CancelFunc
	proactiveSubMu  sync.Mutex
	proactiveSubs   []func(eventName, dataJSON string)

	activeRunMu sync.Mutex
	activeRuns  map[string]*activeStreamRun

	persistMu sync.Mutex
	onPersist func(kind, key, valueJSON string)
}

var (
	bridgeMu      sync.RWMutex
	currentBridge *wasmBridge
)

func getBridge() *wasmBridge {
	bridgeMu.RLock()
	defer bridgeMu.RUnlock()
	return currentBridge
}

func initBridge(ctx context.Context, payloadJSON string, onPersist func(kind, key, valueJSON string)) (map[string]any, error) {
	var p initPayload
	if strings.TrimSpace(payloadJSON) != "" {
		if err := json.Unmarshal([]byte(payloadJSON), &p); err != nil {
			return nil, fmt.Errorf("解析初始化参数失败: %w", err)
		}
	}

	if p.Settings != nil {
		runtime.SetWebToolSettings(*p.Settings)
	} else {
		runtime.SetWebToolSettings(runtime.WebRuntimeSettings{})
	}

	ag, err := runtime.NewAgent(ctx, runtime.DefaultOptions())
	if err != nil {
		return nil, fmt.Errorf("初始化 Wasm Agent 失败: %w", err)
	}

	if p.SystemPrompt != nil && strings.TrimSpace(*p.SystemPrompt) != "" {
		if err := ag.SetSystemPrompt(*p.SystemPrompt); err != nil {
			return nil, err
		}
	}

	if p.ModelStore != nil {
		if err := ag.ImportModelStoreData(*p.ModelStore); err != nil {
			return nil, fmt.Errorf("恢复模型配置失败: %w", err)
		}
	}
	runtime.SyncRAGEmbedder(ag, runtime.GetWebToolSettings().RAGForceTFIDF)

	b := &wasmBridge{
		agent:         ag,
		sessArchived:  make(map[string]bool),
		askUsers:      make(map[string]chan agent2.AskUserResponse),
		confirms:      make(map[string]confirmEntry),
		planApprovals: make(map[string]chan planDecision),
		activeRuns:    make(map[string]*activeStreamRun),
		onPersist:     onPersist,
	}
	b.initInteractionServices(&p)

	for _, id := range p.ArchivedIDs {
		if clean := strings.TrimSpace(id); clean != "" {
			b.sessArchived[clean] = true
		}
	}

	if len(p.KnowledgeDocs) > 0 {
		loaded := make([]kbDocument, 0, len(p.KnowledgeDocs))
		for _, doc := range p.KnowledgeDocs {
			if strings.TrimSpace(doc.Name) == "" || strings.TrimSpace(doc.Text) == "" {
				continue
			}
			chunks, err := ag.AddRAGDocument(ctx, doc.Name, doc.Text)
			if err != nil {
				continue
			}
			doc.Chunks = chunks
			loaded = append(loaded, doc)
		}
		b.kbDocs = loaded
		ag.EnableRAG = len(loaded) > 0
	}

	if ag.MemoryStore != nil {
		for _, se := range p.Sessions {
			ag.MemoryStore.LoadSession(se)
		}

		// 在水合完成后、潜在默认会话创建前挂载持久化钩子，避免回放已持久化数据。
		ag.MemoryStore.OnSave = func(s *memory.Session) {
			if s == nil {
				return
			}
			b.emitPersist("session_upsert", s.ID, s)
		}
		ag.MemoryStore.OnDelete = func(id string) {
			b.emitPersistRaw("session_delete", id, "")
		}

		sessions := ag.ListSessions()
		if len(sessions) == 0 {
			if err := ag.NewSession("默认会话"); err != nil {
				return nil, fmt.Errorf("创建默认会话失败: %w", err)
			}
		} else {
			selected := b.pickInitialSession(sessions)
			if selected != "" {
				_ = ag.SwitchSession(selected)
			}
		}
	}

	bridgeMu.Lock()
	prev := currentBridge
	currentBridge = b
	bridgeMu.Unlock()

	if prev != nil {
		prev.shutdown()
	}

	return b.metaPayload(), nil
}

func (b *wasmBridge) shutdown() {
	b.stopInteractionServices()
	b.activeRunMu.Lock()
	runs := make([]*activeStreamRun, 0, len(b.activeRuns))
	for _, r := range b.activeRuns {
		runs = append(runs, r)
	}
	b.activeRuns = make(map[string]*activeStreamRun)
	b.activeRunMu.Unlock()

	for _, r := range runs {
		if r.cancel != nil {
			r.cancel()
		}
		if r.runner != nil {
			_ = r.runner.Interrupt("运行时重新初始化")
		}
	}
	if b.agent != nil {
		_ = b.agent.Close()
	}
}

func (b *wasmBridge) pickInitialSession(sessions []*memory.Session) string {
	sort.Slice(sessions, func(i, j int) bool {
		return sessions[i].UpdatedAt.After(sessions[j].UpdatedAt)
	})
	b.sessMu.Lock()
	defer b.sessMu.Unlock()
	for _, se := range sessions {
		if !b.sessArchived[se.ID] {
			return se.ID
		}
	}
	if len(sessions) > 0 {
		return sessions[0].ID
	}
	return ""
}

func (b *wasmBridge) emitPersist(kind, key string, value any) {
	raw, err := json.Marshal(value)
	if err != nil {
		return
	}
	b.emitPersistRaw(kind, key, string(raw))
}

func (b *wasmBridge) emitPersistRaw(kind, key, valueJSON string) {
	b.persistMu.Lock()
	cb := b.onPersist
	b.persistMu.Unlock()
	if cb != nil {
		cb(kind, key, valueJSON)
	}
}

func (b *wasmBridge) metaPayload() map[string]any {
	return map[string]any{
		"mode":               "web",
		"workdir":            "",
		"model":              b.agent.Model,
		"models":             b.agent.GetModels(),
		"rag":                b.agent.RAGStatus(),
		"metrics":            b.agent.GetMetrics(),
		"permission_mode":    b.agent.GetPermissionMode(),
		"fast_l1_granted":    b.agent.IsFastL1Granted(),
		"risky_tools":        b.agent.GetRiskyTools(),
		"session_allowed":    b.agent.GetSessionAllowed(),
		"context_tokens":     b.agent.EstimateContextTokens(),
		"max_context_tokens": b.agent.MaxContextTokens,
		"model_store":        true,
	}
}

func (b *wasmBridge) syncRAGAndPersistModels() {
	runtime.SyncRAGEmbedder(b.agent, runtime.GetWebToolSettings().RAGForceTFIDF)
	b.emitPersist("models", "store", b.agent.ExportModelStoreData())
}

func (b *wasmBridge) isSessionRunning(sessionID string) bool {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return false
	}
	b.activeRunMu.Lock()
	_, ok := b.activeRuns[sid]
	b.activeRunMu.Unlock()
	return ok
}

func (b *wasmBridge) getActiveRunner(sessionID string) *agent2.Agent {
	sid := strings.TrimSpace(sessionID)
	if sid != "" {
		b.activeRunMu.Lock()
		run := b.activeRuns[sid]
		b.activeRunMu.Unlock()
		if run != nil && run.runner != nil {
			return run.runner
		}
	}
	return b.agent
}

func redactSecrets(msg string, secrets ...string) string {
	for _, sec := range secrets {
		sec = strings.TrimSpace(sec)
		if sec != "" && msg != "" {
			msg = strings.ReplaceAll(msg, sec, "***MASKED***")
		}
	}
	return msg
}

func formatWasmClientError(err error, secrets ...string) string {
	if err == nil {
		return ""
	}
	if errors.Is(err, context.Canceled) || agent2.IsInterrupted(err) {
		return "请求已取消"
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "请求处理超时，请稍后重试"
	}
	if runtime.IsWasmNetworkOrCORSError(err) {
		detail := redactSecrets(strings.TrimSpace(err.Error()), secrets...)
		var urlErr *url.Error
		if errors.As(err, &urlErr) && urlErr != nil && urlErr.Err != nil {
			detail = redactSecrets(strings.TrimSpace(urlErr.Err.Error()), secrets...)
		}
		return fmt.Sprintf("浏览器请求失败（可能由于目标接口未开启 CORS 跨域支持或网络不可达）：请确认服务端返回了 Access-Control-Allow-Origin（例如 Ollama 需设置 OLLAMA_ORIGINS=*），或改用支持浏览器直连的 CORS 端点。详情：%s", detail)
	}
	return redactSecrets(strings.TrimSpace(err.Error()), secrets...)
}
