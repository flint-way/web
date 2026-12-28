//go:build js && wasm

package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	agent2 "github.com/flint-way/core/agent"
	"github.com/flint-way/web/internal/extract"
	"github.com/flint-way/web/internal/runtime"
)

func decodeJSONPayload(payloadJSON string, dst any) error {
	if strings.TrimSpace(payloadJSON) == "" {
		return nil
	}
	if err := json.Unmarshal([]byte(payloadJSON), dst); err != nil {
		return fmt.Errorf("解析请求参数失败: %w", err)
	}
	return nil
}

func (b *wasmBridge) handleCall(ctx context.Context, method, payloadJSON string) (any, error) {
	switch method {
	case "meta.get":
		return b.metaPayload(), nil
	case "tools.list":
		return b.handleToolsList(), nil
	case "metrics.get":
		return b.agent.GetMetrics(), nil
	case "prompt.get":
		return map[string]any{"prompt": b.agent.SystemPrompt}, nil
	case "prompt.set":
		var req struct {
			Prompt string `json:"prompt"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		if err := b.agent.SetSystemPrompt(req.Prompt); err != nil {
			return nil, err
		}
		b.emitPersist("prompt", "system", b.agent.SystemPrompt)
		return map[string]any{"ok": true, "prompt": b.agent.SystemPrompt}, nil

	case "models.get":
		return b.modelsPayload(nil), nil
	case "models.set":
		var req struct {
			Model string `json:"model"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		if err := b.agent.SetModel(req.Model); err != nil {
			return nil, err
		}
		b.syncRAGAndPersistModels()
		return b.modelsPayload(nil), nil
	case "models.add":
		var req struct {
			Model   string `json:"model"`
			BaseURL string `json:"base_url"`
			APIKey  string `json:"api_key"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		if err := b.agent.AddModel(agent2.ModelEndpoint{
			Model:   req.Model,
			BaseURL: req.BaseURL,
			APIKey:  req.APIKey,
		}); err != nil {
			return nil, err
		}
		b.syncRAGAndPersistModels()
		return b.modelsPayload(nil), nil
	case "models.remove":
		var req struct {
			Model string `json:"model"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		if !b.agent.RemoveModel(req.Model) {
			return nil, fmt.Errorf("无法移除该模型（可能是当前使用中的模型或不存在）")
		}
		b.syncRAGAndPersistModels()
		return b.modelsPayload(nil), nil
	case "models.remote":
		items, err := b.agent.FetchRemoteModels(ctx)
		if err != nil {
			return nil, errors.New(formatWasmClientError(err, b.agent.ApiKey))
		}
		return map[string]any{
			"models":     items,
			"current":    b.agent.Model,
			"local":      b.agent.GetModels(),
			"count":      len(items),
			"persistent": true,
		}, nil
	case "models.sync":
		before := len(b.agent.GetModels())
		synced, err := b.agent.SyncRemoteModels(ctx)
		if err != nil {
			return nil, errors.New(formatWasmClientError(err, b.agent.ApiKey))
		}
		addedCount := len(synced) - before
		if addedCount < 0 {
			addedCount = 0
		}
		b.syncRAGAndPersistModels()
		return b.modelsPayload(map[string]any{
			"ok":     true,
			"added":  addedCount,
			"synced": synced,
		}), nil
	case "models.fetch":
		var req struct {
			BaseURL string `json:"base_url"`
			APIKey  string `json:"api_key"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		base := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
		low := strings.ToLower(base)
		if !strings.HasPrefix(low, "http://") && !strings.HasPrefix(low, "https://") {
			return nil, fmt.Errorf("接口地址必须以 http:// 或 https:// 开头")
		}
		items, err := b.agent.FetchRemoteModelsFrom(ctx, base, strings.TrimSpace(req.APIKey))
		if err != nil {
			return nil, errors.New(formatWasmClientError(err, req.APIKey))
		}
		return map[string]any{
			"models":   items,
			"count":    len(items),
			"base_url": base,
			"current":  b.agent.Model,
			"local":    b.agent.GetModels(),
		}, nil
	case "models.store":
		// Wasm 模式仅使用内存 + IndexedDB 持久化，绝不调用磁盘 EnableModelStore。
		b.syncRAGAndPersistModels()
		return b.modelsPayload(map[string]any{"ok": true}), nil
	case "models.groups.upsert":
		var req agent2.ModelGroup
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		saved, err := b.agent.UpsertModelGroup(req)
		if err != nil {
			return nil, err
		}
		b.syncRAGAndPersistModels()
		return b.modelsPayload(map[string]any{
			"ok":    true,
			"group": saved,
		}), nil
	case "models.groups.delete":
		var req struct {
			ID string `json:"id"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		if err := b.agent.DeleteModelGroup(req.ID); err != nil {
			return nil, err
		}
		b.syncRAGAndPersistModels()
		return b.modelsPayload(map[string]any{"ok": true}), nil
	case "models.groups.fetch":
		var req struct {
			ID string `json:"id"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		items, err := b.agent.FetchModelGroupRemote(ctx, req.ID)
		if err != nil {
			return nil, errors.New(formatWasmClientError(err, b.agent.ApiKey))
		}
		return map[string]any{
			"ok":     true,
			"models": items,
			"count":  len(items),
		}, nil

	case "sessions.list":
		return b.handleSessionsList(), nil
	case "sessions.messages":
		var req struct {
			ID string `json:"id"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		msgs, err := b.agent.GetSessionMessages(req.ID)
		if err != nil {
			return nil, err
		}
		return map[string]any{
			"messages":       buildViewMessages(msgs),
			"context_tokens": b.agent.EstimateContextTokens(),
		}, nil
	case "sessions.create":
		var req struct {
			Title string `json:"title"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		title := strings.TrimSpace(req.Title)
		if title == "" {
			title = "新会话"
		}
		if err := b.agent.NewSession(title); err != nil {
			return nil, err
		}
		return map[string]any{
			"id":    b.agent.CurrentSessionID(),
			"title": title,
		}, nil
	case "sessions.switch":
		var req struct {
			ID string `json:"id"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		if err := b.agent.SwitchSession(req.ID); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true, "id": b.agent.CurrentSessionID()}, nil
	case "sessions.rename":
		var req struct {
			ID    string `json:"id"`
			Title string `json:"title"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		return b.handleSessionsRename(req.ID, req.Title)
	case "sessions.archive":
		var req struct {
			ID       string `json:"id"`
			Archived *bool  `json:"archived"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		return b.handleSessionsArchive(req.ID, req.Archived)
	case "sessions.delete":
		var req struct {
			ID string `json:"id"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		if err := b.agent.DeleteSession(req.ID); err != nil {
			return nil, err
		}
		b.sessMu.Lock()
		changed := false
		if b.sessArchived[req.ID] {
			delete(b.sessArchived, req.ID)
			changed = true
		}
		ids := b.archivedIDsLocked()
		b.sessMu.Unlock()
		if changed {
			b.emitPersist("sessions_meta", "archived", ids)
		}
		return map[string]any{"ok": true, "deleted": req.ID}, nil
	case "sessions.rollback":
		var req struct {
			TurnIndex int `json:"turn_index"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		rolledText, err := b.agent.RollbackToUserTurn(req.TurnIndex)
		if err != nil {
			return nil, err
		}
		var msgs []viewMsg
		if id := b.agent.CurrentSessionID(); id != "" {
			if raw, gErr := b.agent.GetSessionMessages(id); gErr == nil {
				msgs = buildViewMessages(raw)
			}
		}
		return map[string]any{
			"ok":             true,
			"content":        rolledText,
			"messages":       msgs,
			"context_tokens": b.agent.EstimateContextTokens(),
		}, nil

	case "knowledge.list":
		b.kbMu.RLock()
		snap := b.knowledgeSnapshotLocked()
		b.kbMu.RUnlock()
		return snap, nil
	case "knowledge.upload":
		var req struct {
			Files []uploadedByteFile `json:"files"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		return b.handleKnowledgeUpload(ctx, req.Files)
	case "knowledge.addText":
		var req struct {
			Name string `json:"name"`
			Text string `json:"text"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		if strings.TrimSpace(req.Text) == "" {
			return nil, fmt.Errorf("知识库文本内容不能为空")
		}
		kctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		summary, err := b.upsertKnowledgeDoc(kctx, req.Name, "text/markdown", int64(len(req.Text)), req.Text)
		if err != nil {
			return nil, err
		}
		b.kbMu.RLock()
		snap := b.knowledgeSnapshotLocked()
		b.kbMu.RUnlock()
		snap["document"] = summary
		return snap, nil
	case "knowledge.delete":
		var req struct {
			ID string `json:"id"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		return b.handleKnowledgeDelete(ctx, req.ID)
	case "knowledge.search":
		var req struct {
			Query string `json:"query"`
			TopK  int    `json:"top_k,omitempty"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		return b.handleKnowledgeSearch(ctx, req.Query, req.TopK)

	case "upload.process":
		var req struct {
			Files []uploadedByteFile `json:"files"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		return b.handleUploadProcess(req.Files)

	case "chat.queueSteer":
		var req struct {
			SessionID   string              `json:"session_id,omitempty"`
			Message     string              `json:"message"`
			Attachments []agent2.Attachment `json:"attachments,omitempty"`
			Mode        string              `json:"mode,omitempty"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		if strings.TrimSpace(req.Message) == "" && len(req.Attachments) == 0 {
			return nil, fmt.Errorf("消息和附件不能同时为空")
		}
		target := b.getActiveRunner(req.SessionID)
		mode := strings.ToLower(strings.TrimSpace(req.Mode))
		var item agent2.QueuedInput
		var steered bool
		switch mode {
		case "", string(agent2.InputModeSteer):
			item, steered = target.Steer(req.Message, req.Attachments)
		case string(agent2.InputModeInject), string(agent2.InputModeFollowUp):
			item, _ = target.Enqueue(agent2.EnqueueRequest{
				Message:     req.Message,
				Attachments: req.Attachments,
				Mode:        agent2.InputMode(mode),
			})
		default:
			return nil, fmt.Errorf("不支持的队列模式")
		}
		return map[string]any{
			"queued":  target.QueuedCount(),
			"id":      item.ID,
			"mode":    item.Mode,
			"steered": steered,
		}, nil
	case "chat.clearQueue":
		var req struct {
			SessionID string `json:"session_id,omitempty"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		target := b.getActiveRunner(req.SessionID)
		target.ClearQueuedInputs()
		return map[string]any{"queued": 0}, nil
	case "chat.submitAskUser":
		var req struct {
			AskID   string            `json:"ask_id"`
			Answers map[string]string `json:"answers"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		b.confirmMu.Lock()
		ch, ok := b.askUsers[req.AskID]
		if ok {
			delete(b.askUsers, req.AskID)
		}
		b.confirmMu.Unlock()
		if !ok {
			return nil, fmt.Errorf("提问请求已过期或不存在")
		}
		ch <- agent2.AskUserResponse{Answers: req.Answers}
		return map[string]any{"ok": true}, nil
	case "chat.stop":
		var req struct {
			SessionID string `json:"session_id,omitempty"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		sid := strings.TrimSpace(req.SessionID)
		if sid == "" {
			sid = b.agent.CurrentSessionID()
		}
		b.activeRunMu.Lock()
		run := b.activeRuns[sid]
		b.activeRunMu.Unlock()
		stopped := false
		if run != nil {
			stopped = true
			if run.cancel != nil {
				run.cancel()
			}
			if run.runner != nil {
				run.runner.Interrupt("用户停止生成")
			}
		}
		return map[string]any{"ok": true, "stopped": stopped, "session_id": sid}, nil

	case "settings.get":
		return runtime.GetWebToolSettings(), nil
	case "settings.set":
		var req runtime.WebRuntimeSettings
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, err
		}
		saved := runtime.SetWebToolSettings(req)
		runtime.SyncRAGEmbedder(b.agent, saved.RAGForceTFIDF)
		b.emitPersist("settings", "runtime", saved)
		return saved, nil

	default:
		return nil, fmt.Errorf("未知的 RPC 方法: %s", method)
	}
}

func (b *wasmBridge) handleToolsList() map[string]any {
	defs := b.agent.GetAllToolDefinitions()
	type toolInfo struct {
		Name        string `json:"name"`
		Description string `json:"description"`
	}
	tools := make([]toolInfo, 0, len(defs))
	for _, d := range defs {
		tools = append(tools, toolInfo{
			Name:        d.Function.Name,
			Description: d.Function.Description,
		})
	}
	sort.Slice(tools, func(i, j int) bool { return tools[i].Name < tools[j].Name })
	return map[string]any{"tools": tools}
}

func (b *wasmBridge) modelsPayload(extra map[string]any) map[string]any {
	out := map[string]any{
		"current":    b.agent.Model,
		"models":     b.agent.GetModels(),
		"endpoints":  b.agent.GetModelEndpoints(),
		"groups":     b.agent.GetModelGroups(),
		"persistent": true,
	}
	for k, v := range extra {
		out[k] = v
	}
	return out
}

func (b *wasmBridge) archivedIDsLocked() []string {
	ids := make([]string, 0, len(b.sessArchived))
	for id, on := range b.sessArchived {
		if on {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	return ids
}

func (b *wasmBridge) sessionArchivedSet() map[string]bool {
	b.sessMu.Lock()
	defer b.sessMu.Unlock()
	out := make(map[string]bool, len(b.sessArchived))
	for id, on := range b.sessArchived {
		if on {
			out[id] = true
		}
	}
	return out
}

func (b *wasmBridge) handleSessionsList() map[string]any {
	if !b.agent.EnableMemory || b.agent.MemoryStore == nil {
		return map[string]any{"sessions": []any{}, "current": b.agent.CurrentSessionID()}
	}
	current := b.agent.CurrentSessionID()
	sessions := b.agent.ListSessions()
	sort.Slice(sessions, func(i, j int) bool {
		return sessions[i].UpdatedAt.After(sessions[j].UpdatedAt)
	})
	archived := b.sessionArchivedSet()
	type sessionInfo struct {
		ID        string `json:"id"`
		Title     string `json:"title"`
		CreatedAt string `json:"created_at"`
		UpdatedAt string `json:"updated_at"`
		Count     int    `json:"count"`
		Archived  bool   `json:"archived"`
	}
	list := make([]sessionInfo, 0, len(sessions))
	for _, se := range sessions {
		title := se.Title
		if sessionPlaceholderTitle(title) {
			if t := deriveSessionTitle(se.Messages); t != "" {
				title = t
				_ = b.agent.MemoryStore.UpdateTitle(se.ID, t)
			}
		}
		if se.ID != current && !b.isSessionRunning(se.ID) && !hasConversation(se.Messages) && sessionPlaceholderTitle(title) {
			continue
		}
		list = append(list, sessionInfo{
			ID:        se.ID,
			Title:     title,
			CreatedAt: se.CreatedAt.Format("2006-01-02 15:04:05"),
			UpdatedAt: se.UpdatedAt.Format("01-02 15:04"),
			Count:     len(se.Messages),
			Archived:  archived[se.ID],
		})
	}
	return map[string]any{"sessions": list, "current": current}
}

func (b *wasmBridge) handleSessionsRename(id, rawTitle string) (map[string]any, error) {
	title := strings.Join(strings.Fields(strings.TrimSpace(rawTitle)), " ")
	if title == "" {
		return nil, fmt.Errorf("会话标题不能为空")
	}
	if runes := []rune(title); len(runes) > 60 {
		title = string(runes[:60])
	}
	if !b.agent.EnableMemory || b.agent.MemoryStore == nil {
		return nil, fmt.Errorf("记忆功能未启用")
	}
	if err := b.agent.MemoryStore.UpdateTitle(id, title); err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "id": id, "title": title}, nil
}

func (b *wasmBridge) handleSessionsArchive(id string, archivedPtr *bool) (map[string]any, error) {
	if strings.TrimSpace(id) == "" {
		return nil, fmt.Errorf("缺少会话 id")
	}
	if !b.agent.EnableMemory || b.agent.MemoryStore == nil {
		return nil, fmt.Errorf("记忆功能未启用")
	}
	if _, ok := b.agent.MemoryStore.Get(id); !ok {
		return nil, fmt.Errorf("会话不存在")
	}
	archived := true
	if archivedPtr != nil {
		archived = *archivedPtr
	}
	b.sessMu.Lock()
	if archived {
		b.sessArchived[id] = true
	} else {
		delete(b.sessArchived, id)
	}
	ids := b.archivedIDsLocked()
	b.sessMu.Unlock()
	b.emitPersist("sessions_meta", "archived", ids)

	if archived && id == b.agent.CurrentSessionID() {
		if next := b.pickNextActiveSession(id); next != "" {
			_ = b.agent.SwitchSession(next)
		} else if err := b.agent.NewSession("新会话"); err != nil {
			return nil, err
		}
	}
	return map[string]any{
		"ok":       true,
		"archived": archived,
		"current":  b.agent.CurrentSessionID(),
	}, nil
}

func (b *wasmBridge) pickNextActiveSession(skipID string) string {
	archived := b.sessionArchivedSet()
	sessions := b.agent.ListSessions()
	sort.Slice(sessions, func(i, j int) bool {
		return sessions[i].UpdatedAt.After(sessions[j].UpdatedAt)
	})
	for _, se := range sessions {
		if se.ID == skipID || archived[se.ID] {
			continue
		}
		if !hasConversation(se.Messages) && sessionPlaceholderTitle(se.Title) {
			continue
		}
		return se.ID
	}
	return ""
}

func sessionPlaceholderTitle(title string) bool {
	switch strings.TrimSpace(title) {
	case "", "默认会话", "新会话", "未命名会话", "Untitled":
		return true
	}
	return false
}

func hasConversation(msgs []agent2.Message) bool {
	for _, m := range msgs {
		if m.Role == "user" || m.Role == "assistant" {
			return true
		}
	}
	return false
}

func deriveSessionTitle(msgs []agent2.Message) string {
	for _, m := range msgs {
		if m.Role != "user" {
			continue
		}
		text := strings.TrimSpace(m.Message)
		if text == "" {
			continue
		}
		if i := strings.IndexAny(text, "\r\n"); i >= 0 {
			text = text[:i]
		}
		text = strings.Join(strings.Fields(text), " ")
		text = strings.TrimLeft(text, "#>-*` ")
		if text == "" {
			continue
		}
		runes := []rune(text)
		if len(runes) > 28 {
			text = string(runes[:28]) + "…"
		}
		return text
	}
	return ""
}

type viewMsg struct {
	Role        string              `json:"role"`
	Content     string              `json:"content"`
	Reasoning   string              `json:"reasoning,omitempty"`
	TurnIndex   int                 `json:"turn_index"`
	Attachments []agent2.Attachment `json:"attachments,omitempty"`
}

func buildViewMessages(msgs []agent2.Message) []viewMsg {
	out := make([]viewMsg, 0, len(msgs))
	turn := 0
	for _, m := range msgs {
		if m.Role == "user" {
			out = append(out, viewMsg{
				Role:        m.Role,
				Content:     m.Message,
				TurnIndex:   turn,
				Attachments: m.Attachments,
			})
			turn++
		} else if m.Role == "assistant" && (strings.TrimSpace(m.Message) != "" || strings.TrimSpace(m.Reasoning) != "") {
			out = append(out, viewMsg{
				Role:      m.Role,
				Content:   m.Message,
				Reasoning: m.Reasoning,
				TurnIndex: -1,
			})
		}
	}
	return out
}

type uploadedByteFile struct {
	Name        string `json:"name"`
	Mime        string `json:"mime"`
	BytesBase64 string `json:"bytesBase64"`
}

func decodeBase64Bytes(raw string) ([]byte, error) {
	s := strings.TrimSpace(raw)
	if idx := strings.Index(s, ","); idx >= 0 && strings.HasPrefix(strings.ToLower(s[:idx]), "data:") {
		s = s[idx+1:]
	}
	if data, err := base64.StdEncoding.DecodeString(s); err == nil {
		return data, nil
	}
	return base64.RawStdEncoding.DecodeString(s)
}

func (b *wasmBridge) handleUploadProcess(files []uploadedByteFile) (map[string]any, error) {
	if len(files) == 0 {
		return nil, fmt.Errorf("没有文件")
	}
	results := make([]extract.AttachmentItem, 0, len(files))
	for _, f := range files {
		data, err := decodeBase64Bytes(f.BytesBase64)
		if err != nil {
			return nil, fmt.Errorf("文件 %s 解码失败: %w", f.Name, err)
		}
		results = append(results, extract.ProcessUploadedFile(f.Name, f.Mime, data))
	}
	return map[string]any{"files": results}, nil
}

func generateKBDocID() string {
	var raw [6]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return fmt.Sprintf("kb_%d", time.Now().UnixNano())
	}
	return "kb_" + hex.EncodeToString(raw[:])
}

func summarizeKBDoc(d kbDocument) kbDocumentSummary {
	preview := strings.TrimSpace(strings.ReplaceAll(d.Text, "\r\n", "\n"))
	preview = strings.Join(strings.Fields(preview), " ")
	runes := []rune(preview)
	if len(runes) > 140 {
		preview = string(runes[:140]) + "…"
	}
	return kbDocumentSummary{
		ID:        d.ID,
		Name:      d.Name,
		Mime:      d.Mime,
		SizeBytes: d.SizeBytes,
		Chars:     d.Chars,
		Chunks:    d.Chunks,
		CreatedAt: d.CreatedAt,
		Preview:   preview,
	}
}

func (b *wasmBridge) knowledgeSnapshotLocked() map[string]any {
	summaries := make([]kbDocumentSummary, 0, len(b.kbDocs))
	totalChunks := 0
	for _, d := range b.kbDocs {
		summaries = append(summaries, summarizeKBDoc(d))
		totalChunks += d.Chunks
	}
	mode := "tfidf"
	if b.agent != nil && b.agent.RAGStore != nil {
		if b.agent.RAGStore.ChunkCount() > totalChunks {
			totalChunks = b.agent.RAGStore.ChunkCount()
		}
		if runtime.IsRAGEmbeddingActive(b.agent.RAGStore) {
			mode = "embedding"
		}
	}
	return map[string]any{
		"documents":    summaries,
		"total_docs":   len(summaries),
		"total_chunks": totalChunks,
		"mode":         mode,
	}
}

func (b *wasmBridge) upsertKnowledgeDoc(ctx context.Context, name, mimeType string, sizeBytes int64, text string) (kbDocumentSummary, error) {
	cleanName := strings.TrimSpace(filepath.Base(name))
	if cleanName == "" || cleanName == "." {
		cleanName = fmt.Sprintf("note-%s.md", time.Now().Format("20060102-150405"))
	}
	cleanText := strings.TrimSpace(strings.ReplaceAll(text, "\r\n", "\n"))
	if cleanText == "" {
		return kbDocumentSummary{}, fmt.Errorf("文档 %s 未提取到有效文本内容", cleanName)
	}
	const maxDocRunes = 120000
	runes := []rune(cleanText)
	if len(runes) > maxDocRunes {
		cleanText = string(runes[:maxDocRunes]) + "\n... [文档过长已截断]"
		runes = []rune(cleanText)
	}

	chunks, err := b.agent.AddRAGDocument(ctx, cleanName, cleanText)
	if err != nil {
		return kbDocumentSummary{}, fmt.Errorf("索引文档 %s 失败: %w", cleanName, err)
	}

	b.kbMu.Lock()
	now := time.Now().Format(time.RFC3339)
	doc := kbDocument{
		ID:        generateKBDocID(),
		Name:      cleanName,
		Mime:      mimeType,
		SizeBytes: sizeBytes,
		Chars:     len(runes),
		Chunks:    chunks,
		CreatedAt: now,
		Text:      cleanText,
	}
	replaced := false
	for i := range b.kbDocs {
		if strings.EqualFold(b.kbDocs[i].Name, cleanName) {
			doc.ID = b.kbDocs[i].ID
			b.kbDocs[i] = doc
			replaced = true
			break
		}
	}
	if !replaced {
		b.kbDocs = append([]kbDocument{doc}, b.kbDocs...)
	}
	b.agent.EnableRAG = len(b.kbDocs) > 0
	docsCopy := append([]kbDocument(nil), b.kbDocs...)
	b.kbMu.Unlock()

	b.emitPersist("knowledge", "docs", docsCopy)
	return summarizeKBDoc(doc), nil
}

func (b *wasmBridge) handleKnowledgeUpload(ctx context.Context, files []uploadedByteFile) (map[string]any, error) {
	if len(files) == 0 {
		return nil, fmt.Errorf("请选择要导入知识库的文档")
	}
	kctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()

	uploaded := make([]kbDocumentSummary, 0, len(files))
	skipped := make([]string, 0)
	for _, f := range files {
		data, err := decodeBase64Bytes(f.BytesBase64)
		if err != nil {
			skipped = append(skipped, fmt.Sprintf("%s（解码失败）", f.Name))
			continue
		}
		extracted, resolvedMime, skipReason := extract.ExtractKnowledgeText(f.Name, f.Mime, data)
		if skipReason != "" {
			skipped = append(skipped, skipReason)
			continue
		}
		summary, err := b.upsertKnowledgeDoc(kctx, f.Name, resolvedMime, int64(len(data)), extracted)
		if err != nil {
			skipped = append(skipped, fmt.Sprintf("%s（%s）", f.Name, err.Error()))
			continue
		}
		uploaded = append(uploaded, summary)
	}

	if len(uploaded) == 0 {
		msg := "没有可导入的有效文档"
		if len(skipped) > 0 {
			msg = strings.Join(skipped, "；")
		}
		return nil, errors.New(msg)
	}

	b.kbMu.RLock()
	snap := b.knowledgeSnapshotLocked()
	b.kbMu.RUnlock()
	snap["uploaded"] = uploaded
	if len(skipped) > 0 {
		snap["skipped"] = skipped
	}
	return snap, nil
}

func (b *wasmBridge) handleKnowledgeDelete(ctx context.Context, id string) (map[string]any, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, fmt.Errorf("缺少文档 id")
	}
	b.kbMu.Lock()
	idx := -1
	var removed kbDocument
	for i, d := range b.kbDocs {
		if d.ID == id {
			idx = i
			removed = d
			break
		}
	}
	if idx < 0 {
		b.kbMu.Unlock()
		return nil, fmt.Errorf("知识库文档不存在")
	}
	b.kbDocs = append(b.kbDocs[:idx], b.kbDocs[idx+1:]...)
	if b.agent != nil {
		b.agent.EnableRAG = len(b.kbDocs) > 0
	}
	docsCopy := append([]kbDocument(nil), b.kbDocs...)
	snap := b.knowledgeSnapshotLocked()
	b.kbMu.Unlock()

	b.emitPersist("knowledge", "docs", docsCopy)
	if b.agent != nil {
		_ = b.agent.RemoveRAGSource(ctx, removed.Name)
	}
	snap["ok"] = true
	return snap, nil
}

func (b *wasmBridge) handleKnowledgeSearch(ctx context.Context, rawQuery string, topK int) (map[string]any, error) {
	query := strings.TrimSpace(rawQuery)
	if query == "" {
		return nil, fmt.Errorf("请输入检索关键词")
	}
	if topK <= 0 {
		topK = 5
	}
	if topK > 10 {
		topK = 10
	}
	if b.agent == nil || b.agent.RAGStore == nil || b.agent.RAGStore.ChunkCount() == 0 {
		return map[string]any{"results": []any{}}, nil
	}
	chunks, scores, err := b.agent.RAGStore.Search(ctx, query, topK)
	if err != nil {
		return nil, err
	}
	type searchHit struct {
		Source string  `json:"source"`
		Text   string  `json:"text"`
		Score  float64 `json:"score"`
		Index  int     `json:"index"`
	}
	hits := make([]searchHit, 0, len(chunks))
	for i, c := range chunks {
		score := 0.0
		if i < len(scores) {
			score = scores[i]
		}
		hits = append(hits, searchHit{
			Source: c.Source,
			Text:   c.Text,
			Score:  score,
			Index:  c.Index,
		})
	}
	return map[string]any{"results": hits}, nil
}

func (b *wasmBridge) newStreamInteractionHandler(reqCtx context.Context, send func(eventName string, payload any)) agent2.InteractionHandler {
	return agent2.InteractionFuncs{
		OnAskUser: func(askCtx context.Context, askReq agent2.AskUserRequest) (agent2.AskUserResponse, error) {
			aid := fmt.Sprintf("ask_%d", b.confirmID.Add(1))
			ch := make(chan agent2.AskUserResponse, 1)
			b.confirmMu.Lock()
			b.askUsers[aid] = ch
			b.confirmMu.Unlock()

			if send != nil {
				send("ask_user", map[string]any{
					"ask_id":    aid,
					"questions": askReq.Questions,
				})
			}
			cleanup := func() {
				b.confirmMu.Lock()
				delete(b.askUsers, aid)
				b.confirmMu.Unlock()
			}
			var reqDone <-chan struct{}
			if reqCtx != nil {
				reqDone = reqCtx.Done()
			}
			select {
			case resp := <-ch:
				return resp, nil
			case <-askCtx.Done():
				cleanup()
				return agent2.AskUserResponse{}, askCtx.Err()
			case <-reqDone:
				cleanup()
				return agent2.AskUserResponse{}, reqCtx.Err()
			case <-time.After(10 * time.Minute):
				cleanup()
				return agent2.AskUserResponse{}, fmt.Errorf("等待用户回答超时")
			}
		},
	}
}

func (b *wasmBridge) acquireSessionRunner(
	sessionID string,
	reqCtx context.Context,
	cancel context.CancelFunc,
	send func(eventName string, payload any),
) (*agent2.Agent, func(), error) {
	opts := runtime.DefaultOptions()
	opts.EnableMemory = false
	runner, err := runtime.NewAgent(reqCtx, opts)
	if err != nil {
		return nil, func() {}, err
	}

	runner.BaseUrl = b.agent.BaseUrl
	runner.ApiKey = b.agent.ApiKey
	runner.Model = b.agent.Model
	runner.MaxContextTokens = b.agent.MaxContextTokens
	runner.EnableFileMentions = false
	runner.DisableTrace = true
	runner.AuditLogPath = ""
	if sp := b.agent.SystemPrompt; sp != "" {
		_ = runner.SetSystemPrompt(sp)
	}
	if err := runner.ImportModelStoreData(b.agent.ExportModelStoreData()); err != nil {
		_ = runner.Close()
		return nil, func() {}, err
	}
	runner.EnableModelFailover(60 * time.Second)
	if b.agent.RAGStore != nil {
		runner.RAGStore = b.agent.RAGStore
	}
	if b.agent.Metrics != nil {
		runner.Metrics = b.agent.Metrics
	}
	if b.agent.EnableMemory && b.agent.MemoryStore != nil {
		runner.MemoryStore = b.agent.MemoryStore
		runner.EnableMemory = true
	}

	sid := strings.TrimSpace(sessionID)
	if sid != "" {
		if err := runner.SwitchSession(sid); err != nil {
			_ = runner.Close()
			return nil, func() {}, err
		}
	}
	runner.SetInteractionHandler(b.newStreamInteractionHandler(reqCtx, send))

	runEntry := &activeStreamRun{runner: runner, cancel: cancel}
	if sid != "" {
		b.activeRunMu.Lock()
		b.activeRuns[sid] = runEntry
		b.activeRunMu.Unlock()
	}

	release := func() {
		if sid != "" {
			b.activeRunMu.Lock()
			if b.activeRuns[sid] == runEntry {
				delete(b.activeRuns, sid)
			}
			b.activeRunMu.Unlock()
		}
		_ = runner.Close()
		if sid != "" && b.agent != nil && b.agent.CurrentSessionID() == sid {
			_ = b.agent.SwitchSession(sid)
		}
	}
	return runner, release, nil
}

func (b *wasmBridge) startChatStream(requestJSON string, onEvent func(eventName, dataJSON string)) map[string]any {
	var req struct {
		SessionID    string              `json:"session_id,omitempty"`
		Message      string              `json:"message"`
		Attachments  []agent2.Attachment `json:"attachments,omitempty"`
		UseKnowledge bool                `json:"use_knowledge,omitempty"`
	}
	if err := decodeJSONPayload(requestJSON, &req); err != nil {
		return map[string]any{"ok": false, "error": err.Error()}
	}
	req.Message = strings.TrimSpace(req.Message)
	if req.Message == "" && len(req.Attachments) == 0 {
		return map[string]any{"ok": false, "error": "消息和附件不能同时为空"}
	}
	if strings.TrimSpace(b.agent.BaseUrl) == "" || strings.TrimSpace(b.agent.Model) == "" {
		return map[string]any{"ok": false, "error": "请先配置模型与接口地址（Base URL）"}
	}

	var eventMu sync.Mutex
	sendEvent := func(eventName string, payload any) {
		raw, err := json.Marshal(payload)
		if err != nil {
			return
		}
		eventMu.Lock()
		defer eventMu.Unlock()
		if onEvent != nil {
			onEvent(eventName, string(raw))
		}
	}

	sid := strings.TrimSpace(req.SessionID)
	if sid == "" {
		sid = b.agent.CurrentSessionID()
	}

	runCtx, runCancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer runCancel()

	runner, releaseRunner, rErr := b.acquireSessionRunner(sid, runCtx, runCancel, sendEvent)
	if rErr != nil {
		errMsg := "初始化会话执行器失败: " + rErr.Error()
		sendEvent("error", map[string]string{"error": errMsg})
		sendEvent("done", map[string]any{"ok": false})
		return map[string]any{"ok": false, "error": errMsg}
	}
	defer releaseRunner()

	unsub := runner.Subscribe(func(ev agent2.Event) {
		switch ev.Type {
		case agent2.EventTool:
			td, ok := ev.Data.(agent2.ToolEventData)
			if !ok {
				return
			}
			sendEvent("tool", map[string]any{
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
			sendEvent("steps", map[string]any{"steps": ev.Data})
		case agent2.EventInputInjected:
			if in, ok := ev.Data.(agent2.QueuedInput); ok {
				sendEvent("injected", map[string]any{
					"message":     in.Message,
					"attachments": in.Attachments,
				})
			}
		case agent2.EventFailover:
			sendEvent("failover", ev.Data)
		case agent2.EventRetry:
			sendEvent("retry", ev.Data)
		}
	})
	defer func() {
		unsub()
		runner.ClearQueuedInputs()
	}()

	if req.UseKnowledge {
		hits := runner.RetrieveAndInject(runCtx, req.Message)
		sendEvent("knowledge", map[string]any{"hits": hits})
	}

	_, err := runner.RunStreamWithAttachments(runCtx, req.Message, req.Attachments, func(chunk string) {
		sendEvent("chunk", map[string]string{"text": chunk})
	})

	if runner.Model != "" && runner.Model != b.agent.Model {
		if setErr := b.agent.SetModel(runner.Model); setErr == nil {
			b.syncRAGAndPersistModels()
		}
	}

	aborted := err != nil && (errors.Is(err, context.Canceled) || agent2.IsInterrupted(err))
	if err != nil && !aborted {
		sendEvent("error", map[string]string{"error": formatWasmClientError(err, runner.ApiKey, b.agent.ApiKey)})
	}
	sendEvent("metrics", runner.GetMetrics())
	sendEvent("context", map[string]int{
		"tokens":     runner.EstimateContextTokens(),
		"max_tokens": runner.MaxContextTokens,
	})
	sendEvent("done", map[string]any{"ok": err == nil, "aborted": aborted})

	if aborted {
		return map[string]any{"ok": false, "aborted": true}
	}
	if err != nil {
		return map[string]any{"ok": false, "error": formatWasmClientError(err, runner.ApiKey, b.agent.ApiKey)}
	}
	return map[string]any{"ok": true}
}
