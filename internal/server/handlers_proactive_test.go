package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	agent2 "github.com/flint-way/core/agent"
	"github.com/flint-way/core/proactive"
)

type proactiveMessagesBody struct {
	Messages []struct {
		ID    string `json:"id"`
		Title string `json:"title"`
		Body  string `json:"body"`
		At    int64  `json:"at"`
	} `json:"messages"`
}

func proactivePost(t *testing.T, h http.Handler, path string, body any) (int, []byte) {
	t.Helper()
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(raw))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec.Code, rec.Body.Bytes()
}

func proactiveMessages(t *testing.T, h http.Handler, since int64) proactiveMessagesBody {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/proactive/messages?since=%d", since), nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET messages 返回 %d: %s", rec.Code, rec.Body.String())
	}
	var body proactiveMessagesBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("解码 messages 失败: %v", err)
	}
	return body
}

func waitProactiveCount(t *testing.T, h http.Handler, want int) proactiveMessagesBody {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		body := proactiveMessages(t, h, 0)
		if len(body.Messages) >= want {
			return body
		}
		if time.Now().After(deadline) {
			t.Fatalf("等待 proactive 消息 %d 条超时，当前 %d 条", want, len(body.Messages))
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// newProactiveTestServer 注入确定性 Runner 与时钟（白天 10:00），
// 并把门控调到最宽松，单个用例再按需收紧。
func newProactiveTestServer(t *testing.T) (*Server, http.Handler, *atomic.Value) {
	t.Helper()
	ag := agent2.NewAgent()
	srv := New(ag, "web")
	t.Cleanup(srv.Close)
	nowVal := &atomic.Value{}
	nowVal.Store(time.Date(2026, 12, 28, 10, 0, 0, 0, time.Local))
	svc := srv.proactiveService()
	svc.SetRunnerOverride(func(_ context.Context, w proactive.Wakeup) (string, error) {
		return "提醒：" + w.Reason, nil
	})
	svc.SetNowOverride(func() time.Time { return nowVal.Load().(time.Time) })
	h := srv.Handler()
	code, _ := proactivePost(t, h, "/api/proactive/config", map[string]any{
		"quiet_start": 0, "quiet_end": 0, "min_interval_sec": 0, "enabled": true,
	})
	if code != http.StatusOK {
		t.Fatalf("设置 proactive config 返回 %d", code)
	}
	return srv, h, nowVal
}

func TestProactiveTriggerDeliverAndBackfill(t *testing.T) {
	srv, h, now := newProactiveTestServer(t)

	// 订阅 native 事件，验证广播。
	ch := make(chan RawNativeEvent, 4)
	srv.nativeEvMu.Lock()
	if srv.nativeSubs == nil {
		srv.nativeSubs = map[uint64]chan RawNativeEvent{}
	}
	srv.nativeSubs[999] = ch
	srv.nativeEvMu.Unlock()

	code, raw := proactivePost(t, h, "/api/proactive/trigger", map[string]any{"reason": "喝水"})
	if code != http.StatusOK {
		t.Fatalf("trigger 返回 %d: %s", code, raw)
	}
	var trig struct {
		OK        bool `json:"ok"`
		Triggered bool `json:"triggered"`
		Enabled   bool `json:"enabled"`
	}
	if err := json.Unmarshal(raw, &trig); err != nil || !trig.OK || !trig.Triggered || !trig.Enabled {
		t.Fatalf("trigger 响应异常: %s err=%v", raw, err)
	}

	body := waitProactiveCount(t, h, 1)
	msg := body.Messages[0]
	if msg.ID == "" || msg.Title != "喝水" || msg.Body != "提醒：喝水" || msg.At != now.Load().(time.Time).Unix() {
		t.Fatalf("投递消息字段异常: %+v", msg)
	}

	select {
	case ev := <-ch:
		if ev.Type != "proactive_message" {
			t.Fatalf("native 事件类型应为 proactive_message，得到 %s", ev.Type)
		}
		var payload struct {
			ID    string `json:"id"`
			Title string `json:"title"`
			Body  string `json:"body"`
			At    int64  `json:"at"`
		}
		if err := json.Unmarshal(ev.Payload, &payload); err != nil ||
			payload.ID != msg.ID || payload.Body != msg.Body || payload.At != msg.At {
			t.Fatalf("native 事件载荷异常: %s err=%v", ev.Payload, err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("未收到 proactive_message native 广播")
	}

	// 离线补投：since 严格大于过滤。
	if got := proactiveMessages(t, h, msg.At); len(got.Messages) != 0 {
		t.Fatalf("since=at 应补投 0 条，得到 %d", len(got.Messages))
	}
	if got := proactiveMessages(t, h, msg.At-1); len(got.Messages) != 1 {
		t.Fatalf("since=at-1 应补投 1 条，得到 %d", len(got.Messages))
	}
	// 非法 since -> 400
	req := httptest.NewRequest(http.MethodGet, "/api/proactive/messages?since=abc", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("非法 since 应 400，得到 %d", rec.Code)
	}
}

func TestProactiveGateDedupQuietMinIntervalDisabled(t *testing.T) {
	_, h, now := newProactiveTestServer(t)

	proactivePost(t, h, "/api/proactive/trigger", map[string]any{"reason": "开会"})
	waitProactiveCount(t, h, 1)

	// 去重：相同内容再次触发被抑制。
	proactivePost(t, h, "/api/proactive/trigger", map[string]any{"reason": "开会"})
	time.Sleep(300 * time.Millisecond)
	if got := proactiveMessages(t, h, 0); len(got.Messages) != 1 {
		t.Fatalf("去重后应仍为 1 条，得到 %d", len(got.Messages))
	}

	// 免打扰：恢复默认 23-7 并把时钟拨到 23:30。
	proactivePost(t, h, "/api/proactive/config", map[string]any{"quiet_start": 23, "quiet_end": 7})
	now.Store(time.Date(2026, 12, 28, 23, 30, 0, 0, time.Local))
	proactivePost(t, h, "/api/proactive/trigger", map[string]any{"reason": "夜里提醒"})
	time.Sleep(300 * time.Millisecond)
	if got := proactiveMessages(t, h, 0); len(got.Messages) != 1 {
		t.Fatalf("免打扰时段应抑制，得到 %d 条", len(got.Messages))
	}

	// 最小间隔：白天但距上次投递未满 1 小时。
	proactivePost(t, h, "/api/proactive/config", map[string]any{
		"quiet_start": 0, "quiet_end": 0, "min_interval_sec": 3600,
	})
	now.Store(time.Date(2026, 12, 28, 10, 10, 0, 0, time.Local)) // 上次投递 10:00
	proactivePost(t, h, "/api/proactive/trigger", map[string]any{"reason": "间隔内提醒"})
	time.Sleep(300 * time.Millisecond)
	if got := proactiveMessages(t, h, 0); len(got.Messages) != 1 {
		t.Fatalf("最小间隔内应抑制，得到 %d 条", len(got.Messages))
	}

	// 间隔已满 -> 放行。
	now.Store(time.Date(2026, 12, 28, 11, 1, 0, 0, time.Local))
	proactivePost(t, h, "/api/proactive/trigger", map[string]any{"reason": "间隔外提醒"})
	waitProactiveCount(t, h, 2)

	// 关闭后全部抑制。
	proactivePost(t, h, "/api/proactive/config", map[string]any{
		"min_interval_sec": 0, "enabled": false,
	})
	proactivePost(t, h, "/api/proactive/trigger", map[string]any{"reason": "关闭后提醒"})
	time.Sleep(300 * time.Millisecond)
	if got := proactiveMessages(t, h, 0); len(got.Messages) != 2 {
		t.Fatalf("enabled=false 应抑制，得到 %d 条", len(got.Messages))
	}
}

func TestProactiveConfigDefaultsAndValidation(t *testing.T) {
	ag := agent2.NewAgent()
	srv := New(ag, "web")
	defer srv.Close()
	h := srv.Handler()

	req := httptest.NewRequest(http.MethodGet, "/api/proactive/config", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var cfg struct {
		QuietStart     int  `json:"quiet_start"`
		QuietEnd       int  `json:"quiet_end"`
		MinIntervalSec int  `json:"min_interval_sec"`
		IntervalSec    int  `json:"interval_sec"`
		Enabled        bool `json:"enabled"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &cfg); err != nil {
		t.Fatalf("解码 config 失败: %v", err)
	}
	if cfg.QuietStart != 23 || cfg.QuietEnd != 7 || cfg.MinIntervalSec != 1800 || cfg.IntervalSec != 1800 || !cfg.Enabled {
		t.Fatalf("默认配置应为 23/7/1800/enabled，得到 %+v", cfg)
	}
	if code, _ := proactivePost(t, h, "/api/proactive/config", map[string]any{"quiet_start": 24}); code != http.StatusBadRequest {
		t.Fatalf("quiet_start=24 应 400，得到 %d", code)
	}
	if code, _ := proactivePost(t, h, "/api/proactive/config", map[string]any{"min_interval_sec": -1}); code != http.StatusBadRequest {
		t.Fatalf("min_interval_sec=-1 应 400，得到 %d", code)
	}
}

// 无模型配置时 Runner 返回空，门控抑制投递（不打扰、不报错）。
func TestProactiveNoModelSuppressed(t *testing.T) {
	ag := agent2.NewAgent() // 无 ApiKey/BaseUrl/Model
	srv := New(ag, "web")
	defer srv.Close()
	h := srv.Handler()
	proactivePost(t, h, "/api/proactive/config", map[string]any{
		"quiet_start": 0, "quiet_end": 0, "min_interval_sec": 0, "enabled": true,
	})
	code, _ := proactivePost(t, h, "/api/proactive/trigger", map[string]any{"reason": "测试"})
	if code != http.StatusOK {
		t.Fatalf("trigger 返回 %d", code)
	}
	time.Sleep(400 * time.Millisecond)
	if got := proactiveMessages(t, h, 0); len(got.Messages) != 0 {
		t.Fatalf("无模型时应抑制投递，得到 %d 条", len(got.Messages))
	}
}
