package interaction

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/flint-way/core/proactive"
)

type fakeCompleter struct {
	configured bool
	reply      string
}

func (f fakeCompleter) Configured() bool { return f.configured }
func (f fakeCompleter) Complete(_ context.Context, _, _ string) (string, error) {
	return f.reply, nil
}

// 无模型时 interview 降级走通：questioning -> just-do-it -> confirming -> ready。
func TestInterviewServiceDegraded(t *testing.T) {
	svc := NewInterviewService(fakeCompleter{}, nil)
	ctx := context.Background()
	resp, err := svc.Start(ctx, "做个工具", "")
	if err != nil || resp.Stage != "questioning" || !resp.Degraded || resp.Question == nil {
		t.Fatalf("start 异常: %+v err=%v", resp, err)
	}
	resp, err = svc.JustDoIt(ctx, resp.InterviewID)
	if err != nil || resp.Stage != "confirming" || resp.Plan == nil || resp.Sheet == nil {
		t.Fatalf("just-do-it 异常: %+v err=%v", resp, err)
	}
	resp, err = svc.ConfirmPlan(ctx, resp.InterviewID, true, "")
	if err != nil || resp.Stage != "ready" || !strings.Contains(resp.ExecutionPrompt, "做个工具") {
		t.Fatalf("confirm 异常: %+v err=%v", resp, err)
	}
	if _, err := svc.Answer(ctx, "missing", "x"); err != ErrInterviewNotFound {
		t.Fatalf("未知 id 应 ErrInterviewNotFound，得到 %v", err)
	}
}

// proactive：投递回调、补投、去重与免打扰在共享层生效。
func TestProactiveServiceGateAndDeliver(t *testing.T) {
	delivered := make(chan ProactiveMessage, 4)
	svc := NewProactiveService(fakeCompleter{}, func(m ProactiveMessage) { delivered <- m })
	defer svc.Stop()
	nowVal := &atomic.Value{}
	nowVal.Store(time.Date(2026, 12, 28, 10, 0, 0, 0, time.Local))
	svc.SetNowOverride(func() time.Time { return nowVal.Load().(time.Time) })
	svc.SetRunnerOverride(func(_ context.Context, w proactive.Wakeup) (string, error) {
		return "提醒：" + w.Reason, nil
	})
	zero, off := 0, false
	_ = off
	if _, err := svc.SetConfig(ProactiveConfigPatch{
		QuietStart: &zero, QuietEnd: &zero, MinIntervalSec: &zero,
	}); err != nil {
		t.Fatal(err)
	}
	if !svc.Trigger("喝水", "") {
		t.Fatal("trigger 应入队")
	}
	select {
	case msg := <-delivered:
		if msg.Body != "提醒：喝水" || msg.At != nowVal.Load().(time.Time).Unix() {
			t.Fatalf("投递异常: %+v", msg)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("等待投递超时")
	}
	if got := svc.Messages(0); len(got) != 1 {
		t.Fatalf("补投应 1 条，得到 %d", len(got))
	}
	// 去重
	svc.Trigger("喝水", "")
	select {
	case msg := <-delivered:
		t.Fatalf("重复内容不应投递: %+v", msg)
	case <-time.After(300 * time.Millisecond):
	}
	// 免打扰
	qs, qe := 23, 7
	if _, err := svc.SetConfig(ProactiveConfigPatch{QuietStart: &qs, QuietEnd: &qe}); err != nil {
		t.Fatal(err)
	}
	nowVal.Store(time.Date(2026, 12, 28, 23, 30, 0, 0, time.Local))
	svc.Trigger("夜里", "")
	select {
	case msg := <-delivered:
		t.Fatalf("免打扰不应投递: %+v", msg)
	case <-time.After(300 * time.Millisecond):
	}
}
