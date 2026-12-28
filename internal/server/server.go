package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	agent2 "github.com/flint-way/core/agent"
	"github.com/flint-way/web/internal/interaction"
	"github.com/flint-way/web/internal/ui"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type confirmDecision struct {
	Approved    bool   `json:"approved"`
	Reason      string `json:"reason"`
	AlwaysAllow bool   `json:"always_allow"`
}

type confirmEntry struct {
	toolName string
	tier     string
	ch       chan confirmDecision
}

// fastL1Granted 查询核心当前会话是否已一键放行全部 L1_ELEVATED 非高危操作。
func (s *Server) fastL1Granted() bool {
	return s.agent != nil && s.agent.IsFastL1Granted()
}

// grantFastL1 调用核心一键放行全部 L1_ELEVATED 操作（不影响 L2_CRITICAL / L3_FORBIDDEN）。
func (s *Server) grantFastL1() bool {
	if s.agent == nil {
		return false
	}
	s.agent.GrantFastL1ForSession()
	return true
}

// riskTierLabel 返回风控等级的展示文案（与 UI 保持一致）。
func riskTierLabel(tier string) string {
	switch tier {
	case agent2.RiskL0Safe:
		return "安全操作"
	case agent2.RiskL1Elevated:
		return "可控风险"
	case agent2.RiskL2Critical:
		return "极高危操作"
	case agent2.RiskL3Forbidden:
		return "禁止操作"
	default:
		return "待评估"
	}
}

type planDecision struct {
	Approved bool   `json:"approved"`
	Feedback string `json:"feedback"`
}

// Server 为 Web 与 Desktop 提供统一的 HTTP REST + 结构化 SSE 接口及共享静态资源。
type Server struct {
	agent         *agent2.Agent
	mode          string
	workDir       string
	kbMu          sync.RWMutex
	kbFile        string // 仅测试注入：覆盖默认全局知识库 JSON 路径
	kbDocs        []kbDocument
	confirmMu     sync.Mutex
	confirms      map[string]confirmEntry
	confirmID     atomic.Uint64
	planApprovals map[string]chan planDecision
	askUsers      map[string]chan agent2.AskUserResponse

	// 最近项目（工作区）列表：/api/workspace/* 维护，持久化到用户配置目录。
	// wsMu 同时保护 workDir 与 sandbox 的并发读写替换。
	wsMu       sync.Mutex
	wsProjects []string
	wsLoaded   bool

	// 活跃聊天 SSE 流槽位：InteractionHandler 常驻注册一次，交互事件投递到当前活跃流，
	// 消除多连接并发时覆写 Agent.InteractionHandler 的竞态。
	streamMu         sync.Mutex
	activeStreamID   uint64
	activeStreamSend func(eventName string, payload interface{})
	activeStreamCtx  context.Context
	streamSeq        atomic.Uint64

	// 多会话并发执行池：每个会话流式请求拥有独立 Agent 实例与事件通道，互不阻塞。
	agentFactory func() (*agent2.Agent, error)
	activeRunMu  sync.Mutex
	activeRuns   map[string]*agent2.Agent

	// 会话扩展元数据（归档标记 + 占位标题自动生成）：桥接层维护，不改变核心会话文件格式。
	sessMu         sync.Mutex
	sessArchived   map[string]bool
	sessMetaLoaded bool
	sessMetaFile   string // 仅测试注入：覆盖默认的 axis/sessions_meta.json 路径

	// 模型持久化是否启用：桥接层记录，Core 的 EnableModelStore 合入后由 POST /api/models/store 点亮。
	modelStoreOn atomic.Bool

	// 桌面端原生事件广播（拖拽文件路径、工作区变更监听、快捷键等）
	nativeEvMu   sync.Mutex
	nativeSubs   map[uint64]chan RawNativeEvent
	nativeSubSeq atomic.Uint64
	nativeUnsub  func() // 常驻订阅：预演 / 成本 / 经验 / 子智能体 / todo / 运行态 → /api/native/events

	// 交互兼容共享层服务（internal/interaction，与 wasm 形态共用）：
	// 反问式需求摸底 /api/interview/* 与主动唤醒 /api/proactive/*。
	interactionMu sync.Mutex
	interviewSvc  *interaction.InterviewService
	interviewFile string // 仅测试注入：覆盖默认的 flintway/interviews.json 路径
	proactiveSvc  *interaction.ProactiveService
}

// New 创建统一服务实例，mode 通常为 "web" 或 "desktop"。
func New(ag *agent2.Agent, mode string) *Server {
	wd := ""
	if ag != nil && ag.WorkDir != "" {
		wd = ag.WorkDir
	}
	if wd == "" {
		wd, _ = os.Getwd()
	}
	s := &Server{
		agent:         ag,
		mode:          mode,
		workDir:       wd,
		confirms:      make(map[string]confirmEntry),
		planApprovals: make(map[string]chan planDecision),
		askUsers:      make(map[string]chan agent2.AskUserResponse),
		sessArchived:  make(map[string]bool),
		activeRuns:    make(map[string]*agent2.Agent),
	}
	if ag != nil {
		ag.SetInteractionHandler(s.newInteractionHandler())
	}
	// 以下事件与具体聊天轮次无关（侧栏触发、后台子任务、成本闸门、经验沉淀），
	// 必须在服务生命周期内常驻订阅并转发到 /api/native/events，否则前端只能在
	// 聊天 SSE 期间收到它们。
	nativeEventTypes := map[agent2.EventType]bool{
		agent2.EventDryRun:   true,
		agent2.EventCost:     true,
		agent2.EventLesson:   true,
		agent2.EventSubAgent: true,
		agent2.EventTodo:     true,
		agent2.EventRunState: true,
		agent2.EventQueue:    true,
	}
	if ag != nil && ag.Events != nil {
		s.nativeUnsub = ag.Subscribe(func(ev agent2.Event) {
			if !nativeEventTypes[ev.Type] {
				return
			}
			s.EmitNativeRaw(RawNativeEvent{Type: string(ev.Type), Payload: marshalNative(ev.Data)})
		})
	}
	s.loadKnowledgeBase()
	// 主动唤醒 Engine 随 Server 生命周期运行（Close 时停止）。
	s.proactiveService()
	return s
}

// SetAgentFactory 注入按会话创建独立 Agent 实例的工厂函数，启用多会话真正并发对话。
func (s *Server) SetAgentFactory(fn func() (*agent2.Agent, error)) {
	s.agentFactory = fn
}

// isSessionRunning 返回指定会话是否正在后台流式执行中。
func (s *Server) isSessionRunning(sessionID string) bool {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return false
	}
	s.activeRunMu.Lock()
	_, ok := s.activeRuns[sid]
	s.activeRunMu.Unlock()
	return ok
}

// getActiveRunner 返回指定会话当前正在运行的独立 Agent；若无则回退主 Agent。
func (s *Server) getActiveRunner(sessionID string) *agent2.Agent {
	sid := strings.TrimSpace(sessionID)
	if sid != "" {
		s.activeRunMu.Lock()
		runner := s.activeRuns[sid]
		s.activeRunMu.Unlock()
		if runner != nil {
			return runner
		}
	}
	return s.agent
}

// newStreamInteractionHandler 为单条独立 SSE 流构造专属交互回调，避免并发会话
// 互相抢占交互事件。confirm/plan/ask 三条通道齐全（与主 Agent 的常驻 handler
// 共用同一实现，只是事件投递到本流而非活跃流槽位）。
func (s *Server) newStreamInteractionHandler(runner *agent2.Agent, reqCtx context.Context, send func(eventName string, payload interface{})) agent2.InteractionHandler {
	return s.newInteractionHandlerFor(runner, reqCtx, send)
}

// acquireSessionRunner 为单次聊天流获取独立会话执行器，支持多会话同时流式输出互不干扰。
func (s *Server) acquireSessionRunner(
	sessionID string,
	reqCtx context.Context,
	send func(eventName string, payload interface{}),
) (*agent2.Agent, func(), error) {
	if s.agentFactory == nil {
		return s.agent, func() {}, nil
	}
	runner, err := s.agentFactory()
	if err != nil {
		return nil, func() {}, err
	}
	// 同步主 Agent 的实时模型、密钥、系统提示词与全局 RAG 知识库
	runner.BaseUrl = s.agent.BaseUrl
	runner.ApiKey = s.agent.ApiKey
	runner.Model = s.agent.Model
	runner.MaxContextTokens = s.agent.MaxContextTokens
	if sp := s.agent.SystemPrompt; sp != "" {
		_ = runner.SetSystemPrompt(sp)
	}
	if s.agent.RAGStore != nil {
		runner.RAGStore = s.agent.RAGStore
	}
	// 共享主 Agent 的并发安全 MemoryStore，确保多会话并发落盘后切换回来看得到最新回复
	if s.agent.EnableMemory && s.agent.MemoryStore != nil {
		runner.MemoryStore = s.agent.MemoryStore
		runner.EnableMemory = true
	}
	sid := strings.TrimSpace(sessionID)
	if sid != "" {
		if err := runner.SwitchSession(sid); err != nil {
			_ = runner.Close()
			return nil, func() {}, err
		}
	}
	runner.SetInteractionHandler(s.newStreamInteractionHandler(runner, reqCtx, send))

	if sid != "" {
		s.activeRunMu.Lock()
		s.activeRuns[sid] = runner
		s.activeRunMu.Unlock()
	}
	release := func() {
		if sid != "" {
			s.activeRunMu.Lock()
			if s.activeRuns[sid] == runner {
				delete(s.activeRuns, sid)
			}
			s.activeRunMu.Unlock()
		}
		_ = runner.Close()
		// 若主 Agent 正停留在同一会话，重载最新已落盘消息供后续回退/估算使用
		if sid != "" && s.agent != nil && s.agent.CurrentSessionID() == sid {
			_ = s.agent.SwitchSession(sid)
		}
	}
	return runner, release, nil
}

// Close 释放服务持有的后台订阅（常驻事件转发到 /api/native/events），
// 并停止主动唤醒 Engine。
func (s *Server) Close() {
	if s.nativeUnsub != nil {
		s.nativeUnsub()
		s.nativeUnsub = nil
	}
	s.interactionMu.Lock()
	svc := s.proactiveSvc
	s.interactionMu.Unlock()
	if svc != nil {
		svc.Stop()
	}
}

func (s *Server) currentWorkDir() string {
	s.wsMu.Lock()
	defer s.wsMu.Unlock()
	return s.workDir
}

func (s *Server) setWorkDir(abs string) {
	s.wsMu.Lock()
	s.workDir = abs
	s.wsMu.Unlock()
}

func (s *Server) bindActiveStream(ctx context.Context, send func(string, interface{})) uint64 {
	id := s.streamSeq.Add(1)
	s.streamMu.Lock()
	s.activeStreamID = id
	s.activeStreamSend = send
	s.activeStreamCtx = ctx
	s.streamMu.Unlock()
	return id
}

func (s *Server) unbindActiveStream(id uint64) {
	s.streamMu.Lock()
	if s.activeStreamID == id {
		s.activeStreamID = 0
		s.activeStreamSend = nil
		s.activeStreamCtx = nil
	}
	s.streamMu.Unlock()
}

func (s *Server) currentStreamSink() (func(string, interface{}), context.Context) {
	s.streamMu.Lock()
	defer s.streamMu.Unlock()
	return s.activeStreamSend, s.activeStreamCtx
}

func (s *Server) emitInteractiveEvent(eventName string, payload interface{}) {
	send, _ := s.currentStreamSink()
	if send != nil {
		send(eventName, payload)
		return
	}
	s.EmitNativeRaw(RawNativeEvent{Type: eventName, Payload: marshalNative(payload)})
}

func (s *Server) newInteractionHandler() agent2.InteractionHandler {
	return s.newInteractionHandlerFor(s.agent, nil, nil)
}

// newInteractionHandlerFor 构造完整的 InteractionHandler（工具审批 confirm、
// 计划审批 plan、提问 ask_user）。send 非空时事件投递到该 SSE 流、reqCtx 为
// 该流的请求上下文；为空时走活跃流槽位（无活跃流则广播到 /api/native/events）。
// ag 用于风控评估（独立会话 runner 传自身，主 Agent 传 s.agent）。
func (s *Server) newInteractionHandlerFor(ag *agent2.Agent, reqCtx context.Context, send func(eventName string, payload interface{})) agent2.InteractionHandler {
	if ag == nil {
		ag = s.agent
	}
	emit := func(eventName string, payload interface{}) {
		if send != nil {
			send(eventName, payload)
			return
		}
		s.emitInteractiveEvent(eventName, payload)
	}
	reqDoneChan := func() <-chan struct{} {
		ctx := reqCtx
		if ctx == nil {
			_, ctx = s.currentStreamSink()
		}
		if ctx == nil {
			return nil
		}
		return ctx.Done()
	}
	return agent2.InteractionFuncs{
		OnConfirmTool: func(confirmCtx context.Context, call agent2.ToolCall) (bool, string) {
			cid := fmt.Sprintf("cfm_%d", s.confirmID.Add(1))
			ch := make(chan confirmDecision, 1)
			risk := ag.EvaluateToolRisk(call)
			s.confirmMu.Lock()
			s.confirms[cid] = confirmEntry{toolName: call.Function.Name, tier: risk.Tier, ch: ch}
			s.confirmMu.Unlock()

			emit("confirm", map[string]interface{}{
				"confirm_id":      cid,
				"tool_call_id":    call.ID,
				"name":            call.Function.Name,
				"arguments":       call.Function.Arguments,
				"tier":            risk.Tier,
				"tier_label":      riskTierLabel(risk.Tier),
				"reason":          risk.Reason,
				"permission_mode": ag.GetPermissionMode(),
				"fast_l1_granted": s.fastL1Granted(),
			})

			cleanup := func() {
				s.confirmMu.Lock()
				delete(s.confirms, cid)
				s.confirmMu.Unlock()
			}

			reqDone := reqDoneChan()

			select {
			case dec := <-ch:
				return dec.Approved, dec.Reason
			case <-confirmCtx.Done():
				cleanup()
				return false, "运行已中断或被新指令接管"
			case <-reqDone:
				cleanup()
				return false, "客户端已取消连接"
			case <-time.After(2 * time.Minute):
				cleanup()
				return false, "审批超时"
			}
		},
		OnApprovePlan: func(planCtx context.Context, plan string) (bool, string) {
			pid := fmt.Sprintf("plan_%d", s.confirmID.Add(1))
			ch := make(chan planDecision, 1)
			s.confirmMu.Lock()
			s.planApprovals[pid] = ch
			s.confirmMu.Unlock()

			emit("plan", map[string]interface{}{
				"plan_id": pid,
				"phase":   "approval_required",
				"plan":    plan,
			})
			cleanup := func() {
				s.confirmMu.Lock()
				delete(s.planApprovals, pid)
				s.confirmMu.Unlock()
			}

			reqDone := reqDoneChan()

			select {
			case dec := <-ch:
				return dec.Approved, dec.Feedback
			case <-planCtx.Done():
				cleanup()
				return false, "运行已中断"
			case <-reqDone:
				cleanup()
				return false, "客户端已取消连接"
			case <-time.After(3 * time.Minute):
				cleanup()
				return false, "规划审批超时"
			}
		},
		OnAskUser: func(askCtx context.Context, askReq agent2.AskUserRequest) (agent2.AskUserResponse, error) {
			aid := fmt.Sprintf("ask_%d", s.confirmID.Add(1))
			ch := make(chan agent2.AskUserResponse, 1)
			s.confirmMu.Lock()
			s.askUsers[aid] = ch
			s.confirmMu.Unlock()

			emit("ask_user", map[string]interface{}{
				"ask_id":    aid,
				"questions": askReq.Questions,
			})
			cleanup := func() {
				s.confirmMu.Lock()
				delete(s.askUsers, aid)
				s.confirmMu.Unlock()
			}

			reqDone := reqDoneChan()

			select {
			case resp := <-ch:
				return resp, nil
			case <-askCtx.Done():
				cleanup()
				return agent2.AskUserResponse{}, askCtx.Err()
			case <-reqDone:
				cleanup()
				return agent2.AskUserResponse{}, context.Canceled
			case <-time.After(10 * time.Minute):
				cleanup()
				return agent2.AskUserResponse{}, fmt.Errorf("等待用户回答超时")
			}
		},
	}
}

// Handler 返回注册了所有静态资源与 API 路由的 http.Handler。
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	subFS, err := fs.Sub(ui.Assets, "assets")
	if err == nil {
		fileServer := http.FileServer(http.FS(subFS))
		mux.Handle("GET /assets/", fileServer)
		mux.Handle("GET /brand.svg", fileServer)
		mux.Handle("GET /brand.png", fileServer)
	}
	mux.HandleFunc("GET /{$}", s.serveAsset("assets/index.html", "text/html; charset=utf-8"))

	mux.HandleFunc("POST /api/chat/stream", s.handleChatStream)
	mux.HandleFunc("POST /api/chat/queue", s.handleChatQueue)
	mux.HandleFunc("DELETE /api/chat/queue", s.handleChatQueueClear)
	mux.HandleFunc("POST /api/chat/stop", s.handleChatStop)
	mux.HandleFunc("POST /api/interview/start", s.handleInterviewStart)
	mux.HandleFunc("POST /api/interview/answer", s.handleInterviewAnswer)
	mux.HandleFunc("POST /api/interview/just-do-it", s.handleInterviewJustDoIt)
	mux.HandleFunc("POST /api/interview/confirm-plan", s.handleInterviewConfirmPlan)
	mux.HandleFunc("GET /api/proactive/messages", s.handleProactiveMessages)
	mux.HandleFunc("POST /api/proactive/trigger", s.handleProactiveTrigger)
	mux.HandleFunc("GET /api/proactive/config", s.handleProactiveConfigGet)
	mux.HandleFunc("POST /api/proactive/config", s.handleProactiveConfigSet)
	mux.HandleFunc("POST /api/confirm", s.handleConfirm)
	mux.HandleFunc("POST /api/upload", s.handleUpload)
	mux.HandleFunc("GET /api/meta", s.handleMeta)
	mux.HandleFunc("GET /api/metrics", s.handleMetrics)
	mux.HandleFunc("GET /api/cost", s.handleCost)
	mux.HandleFunc("GET /api/tools", s.handleTools)
	mux.HandleFunc("GET /api/models", s.handleModelsGet)
	mux.HandleFunc("POST /api/models", s.handleModelsSet)
	mux.HandleFunc("POST /api/models/add", s.handleModelsAdd)
	mux.HandleFunc("POST /api/models/remove", s.handleModelsRemove)
	mux.HandleFunc("GET /api/models/remote", s.handleRemoteModels)
	mux.HandleFunc("POST /api/models/sync", s.handleModelsSync)
	mux.HandleFunc("POST /api/models/fetch", s.handleModelsFetchFrom)
	mux.HandleFunc("POST /api/models/store", s.handleModelsStore)
	mux.HandleFunc("POST /api/models/groups", s.handleModelGroupUpsert)
	mux.HandleFunc("DELETE /api/models/groups/{id}", s.handleModelGroupDelete)
	mux.HandleFunc("POST /api/models/groups/{id}/fetch", s.handleModelGroupFetch)
	mux.HandleFunc("GET /api/permissions", s.handlePermissionsGet)
	mux.HandleFunc("POST /api/permissions", s.handlePermissionsSet)
	mux.HandleFunc("GET /api/sessions", s.handleListSessions)
	mux.HandleFunc("GET /api/sessions/{id}/messages", s.handleSessionMessages)
	mux.HandleFunc("POST /api/sessions", s.handleNewSession)
	mux.HandleFunc("POST /api/sessions/switch", s.handleSwitchSession)
	mux.HandleFunc("POST /api/sessions/rename", s.handleRenameSession)
	mux.HandleFunc("POST /api/sessions/archive", s.handleArchiveSession)
	mux.HandleFunc("POST /api/sessions/rollback", s.handleRollback)
	mux.HandleFunc("DELETE /api/sessions", s.handleDeleteSession)
	mux.HandleFunc("GET /api/sessions/{id}/export", s.handleExportSessionMarkdown)
	mux.HandleFunc("GET /api/knowledge", s.handleKnowledgeList)
	mux.HandleFunc("POST /api/knowledge/upload", s.handleKnowledgeUpload)
	mux.HandleFunc("POST /api/knowledge/text", s.handleKnowledgeAddText)
	mux.HandleFunc("DELETE /api/knowledge/{id}", s.handleKnowledgeDelete)
	mux.HandleFunc("POST /api/knowledge/search", s.handleKnowledgeSearch)
	mux.HandleFunc("GET /api/rag/status", s.handleRAGStatus)
	mux.HandleFunc("POST /api/rag/dir", s.handleRAGSetDir)
	mux.HandleFunc("GET /api/prompt", s.handlePromptGet)
	mux.HandleFunc("POST /api/prompt", s.handlePromptSet)

	mux.HandleFunc("GET /api/health/models", s.handleModelHealth)
	mux.HandleFunc("GET /api/cache/stats", s.handleCacheStats)
	mux.HandleFunc("DELETE /api/cache", s.handleCacheClear)
	mux.HandleFunc("GET /api/experiences", s.handleExperiencesGet)
	mux.HandleFunc("POST /api/experiences", s.handleExperiencesAdd)
	mux.HandleFunc("DELETE /api/experiences/{id}", s.handleExperiencesDelete)
	mux.HandleFunc("GET /api/checkpoints", s.handleCheckpointsList)
	mux.HandleFunc("POST /api/checkpoints", s.handleCheckpointsSave)
	mux.HandleFunc("POST /api/checkpoints/restore", s.handleCheckpointsRestore)
	mux.HandleFunc("POST /api/checkpoints/fork", s.handleCheckpointsFork)
	mux.HandleFunc("GET /api/dryrun", s.handleDryRunGet)
	mux.HandleFunc("POST /api/dryrun", s.handleDryRunSet)
	mux.HandleFunc("POST /api/dryrun/commit", s.handleDryRunCommit)
	mux.HandleFunc("POST /api/dryrun/discard", s.handleDryRunDiscard)
	mux.HandleFunc("GET /api/replay/list", s.handleReplayList)
	mux.HandleFunc("POST /api/replay/run", s.handleReplayRun)
	mux.HandleFunc("GET /api/replay/get", s.handleReplayGet)
	mux.HandleFunc("POST /api/replay/compare", s.handleReplayCompare)
	mux.HandleFunc("POST /api/replay/diff", s.handleReplayDiff)
	mux.HandleFunc("GET /api/verify", s.handleVerifyGet)
	mux.HandleFunc("POST /api/verify/reload", s.handleVerifyReload)
	mux.HandleFunc("GET /api/tasks", s.handleTasksList)
	mux.HandleFunc("GET /api/tasks/{id}", s.handleTaskStatus)
	mux.HandleFunc("DELETE /api/tasks/{id}", s.handleTaskKill)
	mux.HandleFunc("GET /api/mode", s.handleModeGet)
	mux.HandleFunc("POST /api/mode", s.handleModeSet)
	mux.HandleFunc("POST /api/plan/approve", s.handlePlanApprove)
	mux.HandleFunc("POST /api/ask_user", s.handleAskUserSubmit)
	mux.HandleFunc("GET /api/policy/replay", s.handlePolicyReplay)

	return mux
}

func (s *Server) serveAsset(assetPath, contentType string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		data, err := ui.Assets.ReadFile(assetPath)
		if err != nil {
			http.Error(w, "asset not found", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", contentType)
		_, _ = w.Write(data)
	}
}

func readJSONBody(r *http.Request, dst interface{}) error {
	body, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	if err != nil {
		return fmt.Errorf("读取请求失败: %w", err)
	}
	if err := json.Unmarshal(body, dst); err != nil {
		return fmt.Errorf("解析请求失败: %w", err)
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, v interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// sanitizeClientError 兜底过滤内部网络/URL/运行时错误细节，避免直接暴露给前端用户。
func sanitizeClientError(err error) string {
	if err == nil {
		return ""
	}
	if errors.Is(err, context.Canceled) {
		return "请求已取消"
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "请求处理超时，请稍后重试"
	}
	var urlErr *url.Error
	var netOpErr *net.OpError
	if errors.As(err, &urlErr) || errors.As(err, &netOpErr) {
		return "模型服务连接异常，请稍后重试"
	}
	msg := strings.TrimSpace(err.Error())
	low := strings.ToLower(msg)
	for _, kw := range []string{
		"http://", "https://", "post \"", "get \"",
		"dial tcp", "lookup ", "x509:", "tls:",
		"connection refused", "connection reset", "eof",
		"runtime error:", "goroutine ",
	} {
		if strings.Contains(low, kw) {
			return "模型服务连接异常，请稍后重试"
		}
	}
	return msg
}

func writeInternalError(w http.ResponseWriter, op string, err error) {
	slog.Error(op, "err", err)
	writeJSON(w, http.StatusInternalServerError, map[string]interface{}{"error": "服务器内部错误，请稍后重试"})
}
