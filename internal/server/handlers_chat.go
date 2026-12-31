package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	agent2 "github.com/flint-way/core/agent"
	"github.com/flint-way/web/internal/presenterwire"
)

func (s *Server) handleConfirm(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConfirmID   string `json:"confirm_id"`
		Approved    bool   `json:"approved"`
		Reason      string `json:"reason"`
		AlwaysAllow bool   `json:"always_allow"`
		FastAllow   bool   `json:"fast_allow"`
	}
	if err := readJSONBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	s.confirmMu.Lock()
	entry, ok := s.confirms[req.ConfirmID]
	if ok {
		delete(s.confirms, req.ConfirmID)
	}
	s.confirmMu.Unlock()
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]interface{}{"error": "审批请求已过期或不存在"})
		return
	}
	// L2_CRITICAL 极高危操作不受“本会话始终允许”和 fast 放行影响，必须逐次审批。
	if req.Approved && req.AlwaysAllow && entry.toolName != "" && entry.tier != agent2.RiskL2Critical {
		s.agent.AllowToolForSession(entry.toolName)
	}
	// fast_allow：批准非 L2 操作时一键放行本会话全部 L1_ELEVATED（ScopeFastL1）。
	fastApplied := false
	if req.Approved && req.FastAllow && entry.tier != agent2.RiskL2Critical {
		fastApplied = s.grantFastL1()
	}
	entry.ch <- confirmDecision{Approved: req.Approved, Reason: req.Reason, AlwaysAllow: req.AlwaysAllow}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"ok":              true,
		"session_allowed": s.agent.GetSessionAllowed(),
		"fast_l1_granted": s.fastL1Granted(),
		"fast_l1_applied": fastApplied,
	})
}

func (s *Server) handleChatQueue(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SessionID   string              `json:"session_id,omitempty"`
		Message     string              `json:"message"`
		Attachments []agent2.Attachment `json:"attachments,omitempty"`
		Mode        string              `json:"mode,omitempty"`
	}
	if err := readJSONBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	if strings.TrimSpace(req.Message) == "" && len(req.Attachments) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "消息和附件不能同时为空"})
		return
	}
	target := s.getActiveRunner(req.SessionID)
	if target == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]interface{}{"error": "Agent 未就绪"})
		return
	}
	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	var item agent2.QueuedInput
	var steered, preempted bool
	switch mode {
	case "", string(agent2.InputModeSteer):
		// steer：软打断当前 step 并转向新指令（主人插话的默认路径）。
		item, steered = target.Steer(req.Message, req.Attachments)
	case string(agent2.InputModePreempt):
		// preempt：主人模式抢占，立即打断当前输出/审批/只读工具并清旧队列。
		item, preempted = target.Preempt(req.Message, req.Attachments)
		steered = preempted
	case string(agent2.InputModeInject), string(agent2.InputModeFollowUp):
		item, _ = target.Enqueue(agent2.EnqueueRequest{
			Message:     req.Message,
			Attachments: req.Attachments,
			Mode:        agent2.InputMode(mode),
		})
	default:
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "不支持的队列模式"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"queued":    target.QueuedCount(),
		"id":        item.ID,
		"mode":      item.Mode,
		"steered":   steered,
		"preempted": preempted,
	})
}

// handleChatStop 真正中断当前生成（前端停止按钮）：经 core Agent.Interrupt
// 取消运行上下文（LLM 输出、审批等待、工具执行都会收到取消），并清空排队
// 输入，避免停止后队列里的 followup 又自动跑起来。
// 请求 {session_id?}，返回 {ok, stopped, session_id}；stopped=false 表示
// 该会话当前没有在跑的生成（幂等，前端可放心重复调用）。
func (s *Server) handleChatStop(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SessionID string `json:"session_id,omitempty"`
	}
	// 允许空 body（停止当前会话）。
	if r.ContentLength != 0 {
		if err := readJSONBody(r, &req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
			return
		}
	}
	sid := strings.TrimSpace(req.SessionID)
	target := s.stopTarget(sid)
	stopped := false
	if target != nil {
		stopped = target.Interrupt("用户停止生成")
		target.ClearQueuedInputs()
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"ok":         true,
		"stopped":    stopped,
		"session_id": sid,
	})
}

// stopTarget 解析停止目标：指定会话优先找其独立 runner；多会话并发模式下
// 指定会话没在跑时不误停主 Agent 的其他会话；未指定时停主 Agent，
// 主 Agent 空闲而恰有一个独立 runner 在跑时停那个。
func (s *Server) stopTarget(sessionID string) *agent2.Agent {
	if sessionID != "" {
		s.activeRunMu.Lock()
		runner := s.activeRuns[sessionID]
		s.activeRunMu.Unlock()
		if runner != nil {
			return runner
		}
		if s.agentFactory != nil && s.agent != nil && s.agent.CurrentSessionID() != sessionID {
			return nil
		}
		return s.agent
	}
	if s.agent != nil && s.agent.IsRunning() {
		return s.agent
	}
	s.activeRunMu.Lock()
	defer s.activeRunMu.Unlock()
	if len(s.activeRuns) == 1 {
		for _, runner := range s.activeRuns {
			return runner
		}
	}
	return s.agent
}

func (s *Server) handleChatQueueClear(w http.ResponseWriter, r *http.Request) {
	target := s.getActiveRunner(r.URL.Query().Get("session_id"))
	target.ClearQueuedInputs()
	writeJSON(w, http.StatusOK, map[string]interface{}{"queued": 0})
}

func (s *Server) handleChatStream(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SessionID    string              `json:"session_id,omitempty"`
		Message      string              `json:"message"`
		Attachments  []agent2.Attachment `json:"attachments,omitempty"`
		UseKnowledge bool                `json:"use_knowledge,omitempty"`
	}
	if err := readJSONBody(r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	req.Message = strings.TrimSpace(req.Message)
	if req.Message == "" && len(req.Attachments) == 0 {
		http.Error(w, "消息和附件不能同时为空", http.StatusBadRequest)
		return
	}
	if s.agent.ApiKey == "" || s.agent.BaseUrl == "" || s.agent.Model == "" {
		http.Error(w, "未配置 BASE_URL / API_KEY / MODEL 环境变量", http.StatusBadRequest)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}

	var sseMu sync.Mutex
	sendEvent := func(eventName string, payload interface{}) {
		b, err := json.Marshal(payload)
		if err != nil {
			return
		}
		sseMu.Lock()
		defer sseMu.Unlock()
		_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", eventName, b)
		flusher.Flush()
	}

	sid := strings.TrimSpace(req.SessionID)
	if sid == "" {
		sid = s.agent.CurrentSessionID()
	}
	runner, releaseRunner, rErr := s.acquireSessionRunner(sid, r.Context(), sendEvent)
	if rErr != nil {
		sendEvent("error", map[string]string{"error": "初始化会话执行器失败: " + rErr.Error()})
		sendEvent("done", map[string]bool{"ok": false})
		return
	}
	defer releaseRunner()

	// presenter 投影：与 wasm 形态同契约（事件名 presenter）。
	unsubPresenter := presenterwire.Attach(runner, func(name string, payload any) {
		sendEvent(name, payload)
	})
	defer unsubPresenter()

	var streamID uint64
	if runner == s.agent {
		streamID = s.bindActiveStream(r.Context(), sendEvent)
	}
	unsub := runner.Subscribe(func(ev agent2.Event) {
		switch ev.Type {
		case agent2.EventTool:
			td, ok := ev.Data.(agent2.ToolEventData)
			if !ok {
				return
			}
			sendEvent("tool", map[string]interface{}{
				"id":        td.Call.ID,
				"name":      td.Call.Function.Name,
				"arguments": td.Call.Function.Arguments,
				"phase":     td.Phase,
				"detail":    td.Detail,
			})

		case agent2.EventReasoning:
			if chunk, ok := ev.Data.(string); ok {
				sendEvent("reasoning", map[string]string{"text": chunk})
			}
		case agent2.EventSteps:
			sendEvent("steps", map[string]interface{}{"steps": ev.Data})
		case agent2.EventInputInjected:
			if in, ok := ev.Data.(agent2.QueuedInput); ok {
				// mode 供前端区分打断（steer/preempt）与正常排队注入
				// （inject/followup），前者上一轮须标记「已被打断」。
				sendEvent("injected", map[string]interface{}{
					"id":          in.ID,
					"mode":        in.Mode,
					"message":     in.Message,
					"attachments": in.Attachments,
				})
			}
		case agent2.EventFailover:
			sendEvent("failover", ev.Data)
		case agent2.EventRetry:
			sendEvent("retry", ev.Data)
		case agent2.EventTask:
			sendEvent("task", ev.Data)
		case agent2.EventPlan:
			sendEvent("plan", ev.Data)
		case agent2.EventAskUser:
			sendEvent("ask_user", ev.Data)
		case agent2.EventDryRun:
			sendEvent("dryrun", ev.Data)
		case agent2.EventCost:
			sendEvent("cost", ev.Data)
		case agent2.EventLesson:
			sendEvent("lesson", ev.Data)
		case agent2.EventSubAgent:
			sendEvent("subagent", ev.Data)
		case agent2.EventTodo:
			sendEvent("todo", ev.Data)
		case agent2.EventRunState:
			sendEvent("run_state", ev.Data)
		case agent2.EventQueue:
			sendEvent("queue", ev.Data)
		case agent2.EventTrace:
			sendEvent("trace", ev.Data)
		}
	})
	defer func() {
		unsub()
		if streamID != 0 {
			s.unbindActiveStream(streamID)
		}
		runner.ClearQueuedInputs()
	}()

	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Minute)
	defer cancel()

	if req.UseKnowledge {
		hits := runner.RetrieveAndInject(ctx, req.Message)
		sendEvent("knowledge", map[string]interface{}{"hits": hits})
	}

	_, err := runner.RunStreamWithAttachments(ctx, req.Message, req.Attachments, func(chunk string) {
		sendEvent("chunk", map[string]string{"text": chunk})
	})
	if err != nil {
		slog.Error("对话流式执行失败", "err", err)
		sendEvent("error", map[string]string{"error": sanitizeClientError(err)})
	}
	sendEvent("metrics", runner.GetMetrics())
	sendEvent("context", map[string]int{
		"tokens":     runner.EstimateContextTokens(),
		"max_tokens": runner.MaxContextTokens,
	})
	sendEvent("done", map[string]bool{"ok": err == nil})
}

func (s *Server) handleUpload(w http.ResponseWriter, r *http.Request) {
	const maxSize = 20 << 20
	r.Body = http.MaxBytesReader(w, r.Body, maxSize)
	if err := r.ParseMultipartForm(maxSize); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "上传文件过大或解析失败: " + err.Error()})
		return
	}
	files := r.MultipartForm.File["files"]
	if len(files) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "没有文件"})
		return
	}
	type uploadResponse struct {
		Kind      agent2.AttachmentKind `json:"kind"`
		URL       string                `json:"url,omitempty"`
		Name      string                `json:"name"`
		Mime      string                `json:"mime"`
		Text      string                `json:"text,omitempty"`
		SizeBytes int64                 `json:"size_bytes"`
	}
	var results []uploadResponse
	for _, fh := range files {
		f, err := fh.Open()
		if err != nil {
			writeInternalError(w, "打开上传文件失败", err)
			return
		}
		data, err := io.ReadAll(f)
		_ = f.Close()
		if err != nil {
			writeInternalError(w, "读取上传文件失败", err)
			return
		}
		ext := strings.ToLower(filepath.Ext(fh.Filename))
		mimeType := mime.TypeByExtension(ext)
		if mimeType == "" {
			mimeType = http.DetectContentType(data)
		}
		if idx := strings.Index(mimeType, ";"); idx > 0 {
			mimeType = strings.TrimSpace(mimeType[:idx])
		}

		item := uploadResponse{
			Name:      fh.Filename,
			Mime:      mimeType,
			SizeBytes: int64(len(data)),
		}

		switch {
		case strings.HasPrefix(mimeType, "image/"):
			item.Kind = agent2.AttachmentKindImage
			item.URL = "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(data)
		case ext == ".pdf" || mimeType == "application/pdf":
			item.Kind = agent2.AttachmentKindDocument
			item.Mime = "application/pdf"
			if extracted := extractPDFText(data); extracted != "" {
				item.Text = extracted
			} else {
				item.Text = "[PDF 文件未提取到可选中文本，可能为扫描件或加密文档]"
			}
		case isUploadedTextDoc(ext, mimeType):
			item.Kind = agent2.AttachmentKindText
			text := strings.ReplaceAll(string(data), "\r\n", "\n")
			if !utf8.ValidString(text) {
				text = strings.ToValidUTF8(text, "")
			}
			const maxTextRunes = 60000
			if runes := []rune(text); len(runes) > maxTextRunes {
				text = string(runes[:maxTextRunes]) + "\n... [文档内容过长已截断]"
			}
			item.Text = text
		default:
			item.Kind = agent2.AttachmentKindBinary
			item.URL = "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(data)
		}
		results = append(results, item)
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"files": results})
}

func (s *Server) handlePlanApprove(w http.ResponseWriter, r *http.Request) {
	var req struct {
		PlanID   string `json:"plan_id"`
		Approved bool   `json:"approved"`
		Feedback string `json:"feedback"`
	}
	if err := readJSONBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	s.confirmMu.Lock()
	ch, ok := s.planApprovals[req.PlanID]
	if ok {
		delete(s.planApprovals, req.PlanID)
	}
	s.confirmMu.Unlock()
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]interface{}{"error": "规划审批请求已过期或不存在"})
		return
	}
	ch <- planDecision{Approved: req.Approved, Feedback: req.Feedback}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleAskUserSubmit(w http.ResponseWriter, r *http.Request) {
	var req struct {
		AskID   string            `json:"ask_id"`
		Answers map[string]string `json:"answers"`
	}
	if err := readJSONBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	s.confirmMu.Lock()
	ch, ok := s.askUsers[req.AskID]
	if ok {
		delete(s.askUsers, req.AskID)
	}
	s.confirmMu.Unlock()
	if !ok {
		writeJSON(w, http.StatusNotFound, map[string]interface{}{"error": "提问请求已过期或不存在"})
		return
	}
	ch <- agent2.AskUserResponse{Answers: req.Answers}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
