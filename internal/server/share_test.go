package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	agent2 "github.com/flint-way/core/agent"
)

func TestSessionExportMarkdownAndHideOptions(t *testing.T) {
	ag := agent2.NewAgent()
	if err := ag.EnableMemorySupport(t.TempDir()); err != nil {
		t.Fatalf("EnableMemorySupport failed: %v", err)
	}
	sess := ag.MemoryStore.Create("离线分享测试")
	sid := sess.ID
	if err := ag.MemoryStore.ReplaceMessages(sid, []agent2.Message{
		{Role: "user", Message: "请总结一下架构"},
		{Role: "assistant", Reasoning: "内部推理细节", Message: "这是核心总结内容"},
	}); err != nil {
		t.Fatalf("ReplaceMessages failed: %v", err)
	}

	srv := New(ag, "web")
	t.Cleanup(srv.Close)
	h := srv.Handler()

	// 默认保留思考过程
	req := httptest.NewRequest(http.MethodGet, "/api/sessions/"+sid+"/export", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("export status = %d, body = %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if !strings.Contains(body, "内部推理细节") || !strings.Contains(body, "这是核心总结内容") {
		t.Fatalf("expected reasoning and content in default export: %s", body)
	}

	// 开启 hide_reasoning=1 脱敏
	req2 := httptest.NewRequest(http.MethodGet, "/api/sessions/"+sid+"/export?hide_reasoning=1", nil)
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusOK {
		t.Fatalf("export hide_reasoning status = %d", rec2.Code)
	}
	body2 := rec2.Body.String()
	if strings.Contains(body2, "内部推理细节") {
		t.Fatalf("expected reasoning hidden when hide_reasoning=1: %s", body2)
	}
	if !strings.Contains(body2, "这是核心总结内容") {
		t.Fatalf("expected answer preserved: %s", body2)
	}
}
