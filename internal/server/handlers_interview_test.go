package server

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	agent2 "github.com/flint-way/core/agent"
)

// 无模型配置时 interview 应走内置通用决策点 + DefaultPlan 降级路径，
// 完整状态流转：questioning -> confirming -> ready。

type interviewRespBody struct {
	InterviewID string `json:"interview_id"`
	Stage       string `json:"stage"`
	Question    *struct {
		DecisionID string `json:"decision_id"`
		Question   string `json:"question"`
		Why        string `json:"why"`
		Options    []struct {
			ID          string `json:"id"`
			Label       string `json:"label"`
			Description string `json:"description"`
		} `json:"options"`
		Terms     map[string]string `json:"terms"`
		Remaining int               `json:"remaining"`
		Default   string            `json:"default"`
	} `json:"question"`
	Sheet *struct {
		Goal      string   `json:"goal"`
		Undecided []string `json:"undecided"`
	} `json:"sheet"`
	Plan *struct {
		Goal  string `json:"goal"`
		Steps []struct {
			Title string `json:"title"`
		} `json:"steps"`
	} `json:"plan"`
	Degraded        bool   `json:"degraded"`
	ExecutionPrompt string `json:"execution_prompt"`
}

func newInterviewTestServer(t *testing.T, file string) (*Server, http.Handler) {
	t.Helper()
	ag := agent2.NewAgent() // 无模型配置 -> 降级路径
	srv := New(ag, "web")
	t.Cleanup(srv.Close)
	srv.interviewFile = file
	return srv, srv.Handler()
}

func postInterview(t *testing.T, h http.Handler, path string, body any) (int, interviewRespBody) {
	t.Helper()
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(raw))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var resp interviewRespBody
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("POST %s 响应不是合法 JSON: %v (%s)", path, err, rec.Body.String())
		}
	}
	return rec.Code, resp
}

func TestInterviewDegradedFullFlow(t *testing.T) {
	_, h := newInterviewTestServer(t, filepath.Join(t.TempDir(), "interviews.json"))

	code, resp := postInterview(t, h, "/api/interview/start", map[string]any{"goal": "做一个记账工具"})
	if code != http.StatusOK {
		t.Fatalf("start 返回 %d", code)
	}
	if resp.InterviewID == "" || resp.Stage != "questioning" || !resp.Degraded {
		t.Fatalf("start 应为 questioning+degraded，得到 %+v", resp)
	}
	if resp.Question == nil || resp.Question.DecisionID != "scope" || resp.Question.Remaining != 4 {
		t.Fatalf("首题应为 scope 且 remaining=4，得到 %+v", resp.Question)
	}
	if len(resp.Question.Options) < 2 || resp.Question.Options[0].Description == "" {
		t.Fatalf("选项应带 description，得到 %+v", resp.Question.Options)
	}
	if len(resp.Question.Terms) == 0 || resp.Question.Default == "" {
		t.Fatalf("首题应带 terms 与 default，得到 %+v", resp.Question)
	}
	id := resp.InterviewID

	// 逐题回答：选项、自由文本、选项、选项 -> confirming
	answers := []string{"mvp", "给爸妈用，字要大", "none", "verified"}
	for i, ans := range answers {
		code, resp = postInterview(t, h, "/api/interview/answer", map[string]any{
			"interview_id": id, "value": ans,
		})
		if code != http.StatusOK {
			t.Fatalf("answer %d 返回 %d", i, code)
		}
	}
	if resp.Stage != "confirming" || resp.Question != nil {
		t.Fatalf("答完应进入 confirming 且无 question，得到 stage=%s", resp.Stage)
	}
	if resp.Sheet == nil || resp.Sheet.Goal != "做一个记账工具" {
		t.Fatalf("confirming 应带 sheet，得到 %+v", resp.Sheet)
	}
	if resp.Plan == nil || len(resp.Plan.Steps) == 0 {
		t.Fatalf("confirming 应带 plan 且有步骤，得到 %+v", resp.Plan)
	}

	// confirming 阶段不能再 answer
	if code, _ := postInterview(t, h, "/api/interview/answer", map[string]any{
		"interview_id": id, "value": "mvp",
	}); code != http.StatusConflict {
		t.Fatalf("confirming 阶段 answer 应 409，得到 %d", code)
	}

	code, resp = postInterview(t, h, "/api/interview/confirm-plan", map[string]any{
		"interview_id": id, "approved": true,
	})
	if code != http.StatusOK || resp.Stage != "ready" {
		t.Fatalf("confirm-plan 应进入 ready，得到 %d %+v", code, resp)
	}
	if !strings.Contains(resp.ExecutionPrompt, "做一个记账工具") ||
		!strings.Contains(resp.ExecutionPrompt, "需求单") ||
		!strings.Contains(resp.ExecutionPrompt, "实施计划") {
		t.Fatalf("execution_prompt 应含目标/需求单/计划，得到 %q", resp.ExecutionPrompt)
	}
}

func TestInterviewJustDoItAndRejectReplan(t *testing.T) {
	_, h := newInterviewTestServer(t, filepath.Join(t.TempDir(), "interviews.json"))

	_, resp := postInterview(t, h, "/api/interview/start", map[string]any{"goal": "整理照片"})
	id := resp.InterviewID

	code, resp := postInterview(t, h, "/api/interview/just-do-it", map[string]any{"interview_id": id})
	if code != http.StatusOK || resp.Stage != "confirming" {
		t.Fatalf("just-do-it 应直接进入 confirming，得到 %d stage=%s", code, resp.Stage)
	}
	if resp.Sheet == nil || len(resp.Sheet.Undecided) == 0 {
		t.Fatalf("just-do-it 的 sheet 应标注默认值假设项，得到 %+v", resp.Sheet)
	}
	if resp.Plan == nil || len(resp.Plan.Steps) == 0 {
		t.Fatalf("just-do-it 应带 plan，得到 %+v", resp.Plan)
	}

	// 否决 + 反馈 -> 重新规划，仍 confirming
	code, resp = postInterview(t, h, "/api/interview/confirm-plan", map[string]any{
		"interview_id": id, "approved": false, "feedback": "步骤太粗，拆细一点",
	})
	if code != http.StatusOK || resp.Stage != "confirming" || resp.Plan == nil {
		t.Fatalf("否决后应重新规划回 confirming，得到 %d stage=%s", code, resp.Stage)
	}
	if resp.ExecutionPrompt != "" {
		t.Fatalf("否决时不应给 execution_prompt")
	}

	code, resp = postInterview(t, h, "/api/interview/confirm-plan", map[string]any{
		"interview_id": id, "approved": true,
	})
	if code != http.StatusOK || resp.Stage != "ready" || resp.ExecutionPrompt == "" {
		t.Fatalf("再次确认应 ready 并给 execution_prompt，得到 %d stage=%s", code, resp.Stage)
	}
}

func TestInterviewPersistenceAndErrors(t *testing.T) {
	file := filepath.Join(t.TempDir(), "interviews.json")
	_, h := newInterviewTestServer(t, file)

	if code, _ := postInterview(t, h, "/api/interview/start", map[string]any{"goal": "  "}); code != http.StatusBadRequest {
		t.Fatalf("空 goal 应 400，得到 %d", code)
	}
	if code, _ := postInterview(t, h, "/api/interview/answer", map[string]any{
		"interview_id": "iv_missing", "value": "mvp",
	}); code != http.StatusNotFound {
		t.Fatalf("未知 interview_id 应 404，得到 %d", code)
	}

	_, resp := postInterview(t, h, "/api/interview/start", map[string]any{"goal": "学做菜"})
	id := resp.InterviewID
	_, resp = postInterview(t, h, "/api/interview/answer", map[string]any{
		"interview_id": id, "value": "mvp",
	})
	if resp.Question == nil || resp.Question.DecisionID != "audience" {
		t.Fatalf("第二题应为 audience，得到 %+v", resp.Question)
	}

	// 新 Server 实例从快照文件恢复，可续问。
	_, h2 := newInterviewTestServer(t, file)
	code, resp := postInterview(t, h2, "/api/interview/answer", map[string]any{
		"interview_id": id, "value": "self",
	})
	if code != http.StatusOK || resp.Question == nil || resp.Question.DecisionID != "constraints" {
		t.Fatalf("恢复后应续问 constraints，得到 %d %+v", code, resp.Question)
	}
	if !resp.Degraded {
		t.Fatalf("恢复后应保留 degraded 标记")
	}
}

// POST /api/chat/stop 真正中断进行中的生成，且幂等。
func TestChatStopInterruptsStream(t *testing.T) {
	entered := make(chan struct{}, 1)
	llmSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)
		_, _ = io.WriteString(w, "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"生成中\"}}]}\n\n")
		if flusher != nil {
			flusher.Flush()
		}
		select {
		case entered <- struct{}{}:
		default:
		}
		select {
		case <-r.Context().Done():
		case <-time.After(10 * time.Second):
		}
	}))
	defer llmSrv.Close()

	ag := agent2.NewAgent()
	ag.BaseUrl = llmSrv.URL
	ag.ApiKey = "test-key"
	ag.Model = "test-model"
	_ = ag.EnableMemorySupport(t.TempDir())
	srv := New(ag, "web")
	defer srv.Close()
	apiSrv := httptest.NewServer(srv.Handler())
	defer apiSrv.Close()

	streamDone := make(chan struct{})
	go func() {
		defer close(streamDone)
		resp, err := http.Post(apiSrv.URL+"/api/chat/stream", "application/json",
			strings.NewReader(`{"message":"写一篇长文"}`))
		if err != nil {
			return
		}
		defer resp.Body.Close()
		_, _ = io.Copy(io.Discard, resp.Body)
	}()

	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("等待 LLM 流启动超时")
	}

	stop := func() (bool, bool) {
		resp, err := http.Post(apiSrv.URL+"/api/chat/stop", "application/json",
			strings.NewReader(`{}`))
		if err != nil {
			t.Fatalf("POST /api/chat/stop 失败: %v", err)
		}
		defer resp.Body.Close()
		var body struct {
			OK      bool `json:"ok"`
			Stopped bool `json:"stopped"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
			t.Fatalf("解码 stop 响应失败: %v", err)
		}
		return body.OK, body.Stopped
	}

	if ok, stopped := stop(); !ok || !stopped {
		t.Fatalf("运行中 stop 应 ok=true stopped=true，得到 ok=%v stopped=%v", ok, stopped)
	}
	select {
	case <-streamDone:
	case <-time.After(3 * time.Second):
		t.Fatal("stop 后聊天流未在 3s 内结束")
	}
	// 幂等：没有在跑的生成时 stopped=false。
	if ok, stopped := stop(); !ok || stopped {
		t.Fatalf("空闲时 stop 应 ok=true stopped=false，得到 ok=%v stopped=%v", ok, stopped)
	}
}

// 模型可用时 Planner 解析模型 JSON 决策点/计划，degraded=false。
func TestInterviewModelPlanner(t *testing.T) {
	llmSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var content string
		if strings.Contains(string(body), "决策点") {
			content = `{"points":[{"id":"platform","question":"做哪个平台？","why":"平台决定技术栈","importance":10,"options":[{"id":"web","label":"Web","description":"浏览器里用"},{"id":"app","label":"App","description":"装到手机上"}],"terms":{"技术栈":"实现用的工具组合"},"default":"web"}]}`
		} else {
			content = `{"goal":"做记账工具","in_scope":["记账"],"steps":[{"title":"搭骨架","detail":"初始化项目","acceptance":"能启动"},{"title":"实现记账","acceptance":"能记一笔"}],"acceptance":["可记账"]}`
		}
		w.Header().Set("Content-Type", "application/json")
		resp, _ := json.Marshal(map[string]any{
			"id": "chatcmpl-test", "object": "chat.completion", "created": 1, "model": "test-model",
			"choices": []any{map[string]any{
				"index":         0,
				"message":       map[string]any{"role": "assistant", "content": content},
				"finish_reason": "stop",
			}},
			"usage": map[string]any{"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
		})
		_, _ = w.Write(resp)
	}))
	defer llmSrv.Close()

	ag := agent2.NewAgent()
	ag.BaseUrl = llmSrv.URL
	ag.ApiKey = "test-key"
	ag.Model = "test-model"
	srv := New(ag, "web")
	defer srv.Close()
	srv.interviewFile = filepath.Join(t.TempDir(), "interviews.json")
	h := srv.Handler()

	code, resp := postInterview(t, h, "/api/interview/start", map[string]any{"goal": "做记账工具"})
	if code != http.StatusOK || resp.Degraded {
		t.Fatalf("模型路径不应 degraded，得到 %d degraded=%v", code, resp.Degraded)
	}
	if resp.Question == nil || resp.Question.DecisionID != "platform" || resp.Question.Remaining != 1 {
		t.Fatalf("应使用模型决策点 platform，得到 %+v", resp.Question)
	}
	code, resp = postInterview(t, h, "/api/interview/answer", map[string]any{
		"interview_id": resp.InterviewID, "value": "web",
	})
	if code != http.StatusOK || resp.Stage != "confirming" || resp.Degraded {
		t.Fatalf("答完应 confirming 且非 degraded，得到 %d stage=%s degraded=%v", code, resp.Stage, resp.Degraded)
	}
	if resp.Plan == nil || len(resp.Plan.Steps) != 2 {
		t.Fatalf("应使用模型计划（2 步），得到 %+v", resp.Plan)
	}
}
