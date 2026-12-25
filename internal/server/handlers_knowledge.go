package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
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

type kbStorePayload struct {
	Version   int          `json:"version"`
	UpdatedAt string       `json:"updated_at"`
	Documents []kbDocument `json:"documents"`
}

func (s *Server) knowledgeFilePath() string {
	if strings.TrimSpace(s.kbFile) != "" {
		return s.kbFile
	}
	if env := strings.TrimSpace(os.Getenv("FLINTWAY_KB_FILE")); env != "" {
		return env
	}
	dir, err := os.UserConfigDir()
	if err != nil || dir == "" {
		return filepath.Join(os.TempDir(), "flintway-knowledge.json")
	}
	return filepath.Join(dir, "flintway", "knowledge.json")
}

func generateKBDocID() string {
	var b [6]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("kb_%d", time.Now().UnixNano())
	}
	return "kb_" + hex.EncodeToString(b[:])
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

// loadKnowledgeBase 从持久化 JSON 加载已提取的知识库文档，并重建内存 RAG 索引。
func (s *Server) loadKnowledgeBase() {
	if s.agent == nil {
		return
	}
	path := s.knowledgeFilePath()
	raw, err := os.ReadFile(path)
	if err != nil {
		if !os.IsNotExist(err) {
			slog.Warn("读取持久化知识库失败", "path", path, "err", err)
		}
		return
	}
	var payload kbStorePayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		slog.Warn("解析持久化知识库 JSON 失败", "path", path, "err", err)
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()

	loaded := make([]kbDocument, 0, len(payload.Documents))
	for _, doc := range payload.Documents {
		if strings.TrimSpace(doc.Name) == "" || strings.TrimSpace(doc.Text) == "" {
			continue
		}
		chunks, err := s.agent.AddRAGDocument(ctx, doc.Name, doc.Text)
		if err != nil {
			slog.Warn("知识库文档重建索引失败", "name", doc.Name, "err", err)
			continue
		}
		doc.Chunks = chunks
		loaded = append(loaded, doc)
	}

	s.kbMu.Lock()
	s.kbDocs = loaded
	s.kbMu.Unlock()

	if len(loaded) > 0 {
		s.agent.EnableRAG = true
	}
}

// persistKnowledgeBaseLocked 在持有 s.kbMu 写锁时，将知识库元数据与提取文本原子写入 JSON。
func (s *Server) persistKnowledgeBaseLocked() error {
	path := s.knowledgeFilePath()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	payload := kbStorePayload{
		Version:   1,
		UpdatedAt: time.Now().Format(time.RFC3339),
		Documents: s.kbDocs,
	}
	raw, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (s *Server) knowledgeSnapshotLocked() map[string]interface{} {
	summaries := make([]kbDocumentSummary, 0, len(s.kbDocs))
	totalChunks := 0
	for _, d := range s.kbDocs {
		summaries = append(summaries, summarizeKBDoc(d))
		totalChunks += d.Chunks
	}
	mode := "tfidf"
	if s.agent != nil && s.agent.RAGStore != nil {
		if s.agent.RAGStore.ChunkCount() > totalChunks {
			totalChunks = s.agent.RAGStore.ChunkCount()
		}
		if s.agent.RAGStore.Embedder != nil && !s.agent.RAGStore.UseTFIDF {
			mode = "embedding"
		}
	}
	return map[string]interface{}{
		"documents":    summaries,
		"total_docs":   len(summaries),
		"total_chunks": totalChunks,
		"mode":         mode,
	}
}

func (s *Server) upsertKnowledgeDoc(ctx context.Context, name, mimeType string, sizeBytes int64, text string) (kbDocumentSummary, error) {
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

	chunks, err := s.agent.AddRAGDocument(ctx, cleanName, cleanText)
	if err != nil {
		return kbDocumentSummary{}, fmt.Errorf("索引文档 %s 失败: %w", cleanName, err)
	}

	s.kbMu.Lock()
	defer s.kbMu.Unlock()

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
	for i := range s.kbDocs {
		if strings.EqualFold(s.kbDocs[i].Name, cleanName) {
			doc.ID = s.kbDocs[i].ID
			s.kbDocs[i] = doc
			replaced = true
			break
		}
	}
	if !replaced {
		s.kbDocs = append([]kbDocument{doc}, s.kbDocs...)
	}
	s.agent.EnableRAG = len(s.kbDocs) > 0

	if err := s.persistKnowledgeBaseLocked(); err != nil {
		return kbDocumentSummary{}, fmt.Errorf("持久化知识库失败: %w", err)
	}
	return summarizeKBDoc(doc), nil
}

// handleKnowledgeList 返回全局持久知识库的文档摘要与索引状态。
func (s *Server) handleKnowledgeList(w http.ResponseWriter, r *http.Request) {
	s.kbMu.RLock()
	snap := s.knowledgeSnapshotLocked()
	s.kbMu.RUnlock()
	writeJSON(w, http.StatusOK, snap)
}

// handleKnowledgeUpload 接收 PDF / Markdown / TXT 等文档，提取文本后增量索引并持久化（不保留原始上传文件）。
func (s *Server) handleKnowledgeUpload(w http.ResponseWriter, r *http.Request) {
	const maxSize = 25 << 20
	r.Body = http.MaxBytesReader(w, r.Body, maxSize)
	if err := r.ParseMultipartForm(maxSize); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "上传文件过大或解析失败: " + err.Error()})
		return
	}
	files := r.MultipartForm.File["files"]
	if len(files) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "请选择要导入知识库的文档"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()

	uploaded := make([]kbDocumentSummary, 0, len(files))
	skipped := make([]string, 0)

	for _, fh := range files {
		f, err := fh.Open()
		if err != nil {
			skipped = append(skipped, fmt.Sprintf("%s（打开失败）", fh.Filename))
			continue
		}
		data, err := io.ReadAll(io.LimitReader(f, 20<<20))
		_ = f.Close()
		if err != nil {
			skipped = append(skipped, fmt.Sprintf("%s（读取失败）", fh.Filename))
			continue
		}

		ext := strings.ToLower(filepath.Ext(fh.Filename))
		mimeType := mime.TypeByExtension(ext)
		if mimeType == "" {
			mimeType = http.DetectContentType(data)
		}

		var extracted string
		switch {
		case ext == ".pdf" || strings.Contains(strings.ToLower(mimeType), "pdf"):
			extracted = extractPDFText(data)
			if extracted == "" {
				skipped = append(skipped, fmt.Sprintf("%s（未提取到 PDF 文本，可能为扫描图片版）", fh.Filename))
				continue
			}
		case isUploadedTextDoc(ext, mimeType):
			if utf8.Valid(data) {
				extracted = string(data)
			} else {
				extracted = strings.ToValidUTF8(string(data), "")
			}
		default:
			skipped = append(skipped, fmt.Sprintf("%s（仅支持 PDF / Markdown / TXT 等文本文档）", fh.Filename))
			continue
		}

		summary, err := s.upsertKnowledgeDoc(ctx, fh.Filename, mimeType, int64(len(data)), extracted)
		if err != nil {
			skipped = append(skipped, fmt.Sprintf("%s（%s）", fh.Filename, err.Error()))
			continue
		}
		uploaded = append(uploaded, summary)
	}

	if len(uploaded) == 0 {
		msg := "没有可导入的有效文档"
		if len(skipped) > 0 {
			msg = strings.Join(skipped, "；")
		}
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": msg, "skipped": skipped})
		return
	}

	s.kbMu.RLock()
	snap := s.knowledgeSnapshotLocked()
	s.kbMu.RUnlock()
	snap["uploaded"] = uploaded
	if len(skipped) > 0 {
		snap["skipped"] = skipped
	}
	writeJSON(w, http.StatusOK, snap)
}

// handleKnowledgeAddText 允许用户直接粘贴 Markdown / 纯文本笔记加入全局知识库。
func (s *Server) handleKnowledgeAddText(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
		Text string `json:"text"`
	}
	if err := readJSONBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	if strings.TrimSpace(req.Text) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "知识库文本内容不能为空"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()

	summary, err := s.upsertKnowledgeDoc(ctx, req.Name, "text/markdown", int64(len(req.Text)), req.Text)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}

	s.kbMu.RLock()
	snap := s.knowledgeSnapshotLocked()
	s.kbMu.RUnlock()
	snap["document"] = summary
	writeJSON(w, http.StatusOK, snap)
}

// handleKnowledgeDelete 删除指定 ID 的知识库文档并移除其内存切片。
func (s *Server) handleKnowledgeDelete(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "缺少文档 id"})
		return
	}

	s.kbMu.Lock()
	idx := -1
	var removed kbDocument
	for i, d := range s.kbDocs {
		if d.ID == id {
			idx = i
			removed = d
			break
		}
	}
	if idx < 0 {
		s.kbMu.Unlock()
		writeJSON(w, http.StatusNotFound, map[string]interface{}{"error": "知识库文档不存在"})
		return
	}
	s.kbDocs = append(s.kbDocs[:idx], s.kbDocs[idx+1:]...)
	if s.agent != nil {
		s.agent.EnableRAG = len(s.kbDocs) > 0
	}
	err := s.persistKnowledgeBaseLocked()
	snap := s.knowledgeSnapshotLocked()
	s.kbMu.Unlock()

	if err != nil {
		writeInternalError(w, "保存知识库删除结果失败", err)
		return
	}
	if s.agent != nil {
		_ = s.agent.RemoveRAGSource(r.Context(), removed.Name)
	}
	snap["ok"] = true
	writeJSON(w, http.StatusOK, snap)
}

// handleKnowledgeSearch 提供前端调试/预览知识库检索命中的接口。
func (s *Server) handleKnowledgeSearch(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Query string `json:"query"`
		TopK  int    `json:"top_k,omitempty"`
	}
	if err := readJSONBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	req.Query = strings.TrimSpace(req.Query)
	if req.Query == "" {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "请输入检索关键词"})
		return
	}
	topK := req.TopK
	if topK <= 0 {
		topK = 5
	}
	if topK > 10 {
		topK = 10
	}
	if s.agent == nil || s.agent.RAGStore == nil || s.agent.RAGStore.ChunkCount() == 0 {
		writeJSON(w, http.StatusOK, map[string]interface{}{"results": []interface{}{}})
		return
	}
	chunks, scores, err := s.agent.RAGStore.Search(r.Context(), req.Query, topK)
	if err != nil {
		writeInternalError(w, "知识库检索失败", err)
		return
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
	writeJSON(w, http.StatusOK, map[string]interface{}{"results": hits})
}
