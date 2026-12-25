package server

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	agent2 "github.com/flint-way/core/agent"
)

func newTestKnowledgeServer(t *testing.T, kbFile string) (*Server, http.Handler) {
	t.Helper()
	ag := agent2.NewAgent()
	store := agent2.NewRAGStore(nil)
	store.UseTFIDF = true
	ag.RAGStore = store

	srv := New(ag, "web")
	srv.kbFile = kbFile
	srv.loadKnowledgeBase()
	t.Cleanup(srv.Close)
	return srv, srv.Handler()
}

func TestKnowledgeUploadSearchPersistAndDelete(t *testing.T) {
	kbFile := filepath.Join(t.TempDir(), "knowledge.json")
	_, handler := newTestKnowledgeServer(t, kbFile)

	// 1. 上传 Markdown 文档
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, err := mw.CreateFormFile("files", "flintway-guide.md")
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	_, _ = fw.Write([]byte("# Flintway Web 架构\n\nFlintway Web 是零破坏面的浏览器问答与知识空间，支持全局持久知识库与离线 TF-IDF 检索。"))
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/knowledge/upload", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("upload failed: status=%d body=%s", rec.Code, rec.Body.String())
	}

	var uploadResp struct {
		TotalDocs   int                 `json:"total_docs"`
		TotalChunks int                 `json:"total_chunks"`
		Documents   []kbDocumentSummary `json:"documents"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &uploadResp); err != nil {
		t.Fatalf("decode upload resp: %v", err)
	}
	if uploadResp.TotalDocs != 1 || uploadResp.TotalChunks == 0 || len(uploadResp.Documents) != 1 {
		t.Fatalf("unexpected upload resp: %+v", uploadResp)
	}
	docID := uploadResp.Documents[0].ID

	// 2. 通过粘贴文本接口新增第二条知识库笔记
	textReq := httptest.NewRequest(http.MethodPost, "/api/knowledge/text", strings.NewReader(`{"name":"deploy-notes.txt","text":"使用 FLINTWAY_KB_FILE 可自定义全局知识库 JSON 文件路径。"}`))
	textReq.Header.Set("Content-Type", "application/json")
	textRec := httptest.NewRecorder()
	handler.ServeHTTP(textRec, textReq)
	if textRec.Code != http.StatusOK {
		t.Fatalf("add text failed: status=%d body=%s", textRec.Code, textRec.Body.String())
	}

	// 3. 模拟服务重启：使用同一 kbFile 新建 Server，应自动恢复索引并能检索命中
	_, restartedHandler := newTestKnowledgeServer(t, kbFile)
	searchReq := httptest.NewRequest(http.MethodPost, "/api/knowledge/search", strings.NewReader(`{"query":"FLINTWAY_KB_FILE 知识库路径","top_k":3}`))
	searchReq.Header.Set("Content-Type", "application/json")
	searchRec := httptest.NewRecorder()
	restartedHandler.ServeHTTP(searchRec, searchReq)
	if searchRec.Code != http.StatusOK {
		t.Fatalf("search failed: status=%d body=%s", searchRec.Code, searchRec.Body.String())
	}
	if !strings.Contains(searchRec.Body.String(), "deploy-notes.txt") {
		t.Fatalf("expected deploy-notes.txt in search results, got: %s", searchRec.Body.String())
	}

	// 4. 删除第一篇文档后验证列表数量为 1
	delReq := httptest.NewRequest(http.MethodDelete, "/api/knowledge/"+docID, nil)
	delRec := httptest.NewRecorder()
	restartedHandler.ServeHTTP(delRec, delReq)
	if delRec.Code != http.StatusOK {
		t.Fatalf("delete failed: status=%d body=%s", delRec.Code, delRec.Body.String())
	}
	var delResp struct {
		TotalDocs int `json:"total_docs"`
	}
	if err := json.Unmarshal(delRec.Body.Bytes(), &delResp); err != nil {
		t.Fatalf("decode delete resp: %v", err)
	}
	if delResp.TotalDocs != 1 {
		t.Fatalf("expected 1 remaining doc, got %d", delResp.TotalDocs)
	}
}
