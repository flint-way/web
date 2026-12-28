package interaction

// 主动唤醒服务：接 core/proactive Engine，与传输无关。
//
//   - Runner 用 Completer 把 Wakeup.Reason/Payload 拼成 prompt 发一次
//     非流式补全；无模型配置时返回空，门控抑制投递（不打扰）。
//   - Deliverer 把消息存入内存队列（供补投），并经 onDeliver 回调推送
//     给传输层（server: SSE 广播；wasm: JS 订阅回调 + Notification API）。
//   - 门控：core/proactive RuleGate，默认免打扰 23:00–07:00、最小间隔
//     30 分钟、24 小时内容去重；enabled=false 全部抑制。配置可动态调整
//     （Judge 每次判断时读当前配置）。
//   - 浏览器边界：Engine worker 与定时触发都活在页面内，页面开着才
//     运行、关页面即停，没有后台推送；interval_sec 是页面内定时检查
//     间隔（wasm bridge 的 ticker 据此触发，0 表示只手动触发）。
//     跨页面重开的补投靠持久化回调把消息存进 IndexedDB 后 Restore。

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/flint-way/core/proactive"
)

type ProactiveConfig struct {
	QuietStart     int  `json:"quiet_start"`      // 免打扰起始小时（含）0-23
	QuietEnd       int  `json:"quiet_end"`        // 免打扰结束小时（不含）0-23；与 start 相等不启用
	MinIntervalSec int  `json:"min_interval_sec"` // 两次投递最小间隔秒，0 不限
	IntervalSec    int  `json:"interval_sec"`     // 页面内定时检查间隔秒，0 只手动触发
	Enabled        bool `json:"enabled"`
}

func DefaultProactiveConfig() ProactiveConfig {
	return ProactiveConfig{
		QuietStart:     23,
		QuietEnd:       7,
		MinIntervalSec: 1800,
		IntervalSec:    1800,
		Enabled:        true,
	}
}

// ProactiveConfigPatch 部分更新（nil 字段不变）。
type ProactiveConfigPatch struct {
	QuietStart     *int  `json:"quiet_start,omitempty"`
	QuietEnd       *int  `json:"quiet_end,omitempty"`
	MinIntervalSec *int  `json:"min_interval_sec,omitempty"`
	IntervalSec    *int  `json:"interval_sec,omitempty"`
	Enabled        *bool `json:"enabled,omitempty"`
}

type ProactiveMessage struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Body  string `json:"body"`
	At    int64  `json:"at"` // unix 秒
}

const proactiveMaxMessages = 200

// PersistHook 在消息/配置变化时回调传输层持久化（kind 为
// "proactive_messages" / "proactive_config"，data 为 JSON）。
type PersistHook func(kind string, data []byte)

type ProactiveService struct {
	completer Completer
	onDeliver func(ProactiveMessage)

	mu       sync.Mutex
	cfg      ProactiveConfig
	messages []ProactiveMessage // 旧 -> 新
	engine   *proactive.Engine
	persist  PersistHook

	// 测试注入（生产为 nil）。
	runnerOverride func(ctx context.Context, w proactive.Wakeup) (string, error)
	nowOverride    func() time.Time
}

func NewProactiveService(completer Completer, onDeliver func(ProactiveMessage)) *ProactiveService {
	return &ProactiveService{
		completer: completer,
		onDeliver: onDeliver,
		cfg:       DefaultProactiveConfig(),
	}
}

func (s *ProactiveService) SetPersistHook(fn PersistHook) {
	s.mu.Lock()
	s.persist = fn
	s.mu.Unlock()
}

// SetRunnerOverride / SetNowOverride 仅供测试注入确定性行为。
func (s *ProactiveService) SetRunnerOverride(fn func(ctx context.Context, w proactive.Wakeup) (string, error)) {
	s.mu.Lock()
	s.runnerOverride = fn
	s.mu.Unlock()
}

func (s *ProactiveService) SetNowOverride(fn func() time.Time) {
	s.mu.Lock()
	s.nowOverride = fn
	s.mu.Unlock()
}

func (s *ProactiveService) now() time.Time {
	s.mu.Lock()
	fn := s.nowOverride
	s.mu.Unlock()
	if fn != nil {
		return fn()
	}
	return time.Now()
}

// Restore 水合存量消息与配置（wasm init / server 启动），不触发投递回调。
func (s *ProactiveService) Restore(messages []ProactiveMessage, cfg *ProactiveConfig) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(messages) > 0 {
		s.messages = append([]ProactiveMessage(nil), messages...)
		if len(s.messages) > proactiveMaxMessages {
			s.messages = s.messages[len(s.messages)-proactiveMaxMessages:]
		}
	}
	if cfg != nil {
		s.cfg = *cfg
	}
}

// Start 启动 Engine（幂等）。Stop 后可再次 Start。
func (s *ProactiveService) Start() {
	s.mu.Lock()
	if s.engine != nil {
		s.mu.Unlock()
		return
	}
	s.mu.Unlock()

	eng, err := proactive.NewEngine(proactive.Config{
		Runner:    proactive.RunnerFunc(s.run),
		Deliverer: proactive.DelivererFunc(s.deliver),
		Judge:     proactive.JudgeFunc(s.judge),
		Now:       s.now,
		OnEvent: func(ev proactive.Event) {
			if ev.Kind == proactive.EventSuppressed || ev.Kind == proactive.EventRunFailed {
				slog.Debug("proactive 事件", "kind", string(ev.Kind), "detail", ev.Detail, "err", ev.Err)
			}
		},
	})
	if err != nil {
		slog.Error("proactive Engine 创建失败", "err", err)
		return
	}
	if err := eng.Start(context.Background()); err != nil {
		slog.Error("proactive Engine 启动失败", "err", err)
		return
	}
	s.mu.Lock()
	if s.engine == nil {
		s.engine = eng
	} else {
		eng.Stop()
	}
	s.mu.Unlock()
}

func (s *ProactiveService) Stop() {
	s.mu.Lock()
	eng := s.engine
	s.engine = nil
	s.mu.Unlock()
	if eng != nil {
		eng.Stop()
	}
}

func (s *ProactiveService) run(ctx context.Context, w proactive.Wakeup) (string, error) {
	s.mu.Lock()
	override := s.runnerOverride
	s.mu.Unlock()
	if override != nil {
		return override(ctx, w)
	}
	if s.completer == nil || !s.completer.Configured() {
		return "", nil
	}
	var user strings.Builder
	user.WriteString("触发原因：")
	user.WriteString(strings.TrimSpace(w.Reason))
	if strings.TrimSpace(w.Payload) != "" {
		user.WriteString("\n\n附加信息：\n")
		user.WriteString(strings.TrimSpace(w.Payload))
	}
	if strings.TrimSpace(w.Context) != "" {
		user.WriteString("\n\n背景上下文：\n")
		user.WriteString(strings.TrimSpace(w.Context))
	}
	out, err := s.completer.Complete(ctx,
		"你是主动助手。用户没有发消息，是系统在特定时机唤醒你。"+
			"如果确实有值得现在告诉用户的内容，用简洁中文写一条通知正文（不要标题、不要寒暄）；"+
			"如果没什么值得打扰用户的，只输出 NONE。",
		user.String())
	if err != nil {
		return "", err
	}
	if strings.EqualFold(strings.TrimSpace(out), "NONE") {
		return "", nil
	}
	return out, nil
}

func (s *ProactiveService) judge(ctx context.Context, c proactive.Candidate) proactive.Decision {
	cfg := s.Config()
	if !cfg.Enabled {
		return proactive.Decision{Code: "disabled", Reason: "主动消息已关闭"}
	}
	gate := proactive.NewRuleGate(proactive.GateConfig{
		QuietHours:  &proactive.QuietHours{StartHour: cfg.QuietStart, EndHour: cfg.QuietEnd},
		MinInterval: time.Duration(cfg.MinIntervalSec) * time.Second,
		DedupWindow: 24 * time.Hour,
	})
	return gate.Judge(ctx, c)
}

func (s *ProactiveService) deliver(_ context.Context, d proactive.Delivery) error {
	msg := ProactiveMessage{ID: d.ID, Title: d.Title, Body: d.Body, At: d.CreatedAt.Unix()}
	s.mu.Lock()
	s.messages = append(s.messages, msg)
	if len(s.messages) > proactiveMaxMessages {
		s.messages = append([]ProactiveMessage(nil), s.messages[len(s.messages)-proactiveMaxMessages:]...)
	}
	snapshot := append([]ProactiveMessage(nil), s.messages...)
	persist := s.persist
	s.mu.Unlock()

	if persist != nil {
		if raw, err := json.Marshal(snapshot); err == nil {
			persist("proactive_messages", raw)
		}
	}
	if s.onDeliver != nil {
		s.onDeliver(msg)
	}
	return nil
}

// Trigger 手动触发一次唤醒（异步经 Engine 门控投递）。
func (s *ProactiveService) Trigger(reason, payload string) bool {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		reason = "手动触发"
	}
	s.Start()
	s.mu.Lock()
	eng := s.engine
	s.mu.Unlock()
	if eng == nil {
		return false
	}
	return eng.TriggerNow(proactive.Wakeup{Kind: "manual", Reason: reason, Payload: payload})
}

// Messages 返回 since（unix 秒，严格大于）之后的消息，旧 -> 新，供补投。
func (s *ProactiveService) Messages(since int64) []ProactiveMessage {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]ProactiveMessage, 0, len(s.messages))
	for _, m := range s.messages {
		if m.At > since {
			out = append(out, m)
		}
	}
	return out
}

func (s *ProactiveService) Config() ProactiveConfig {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cfg
}

func (s *ProactiveService) SetConfig(patch ProactiveConfigPatch) (ProactiveConfig, error) {
	for _, h := range []*int{patch.QuietStart, patch.QuietEnd} {
		if h != nil && (*h < 0 || *h > 23) {
			return ProactiveConfig{}, fmt.Errorf("quiet_start/quiet_end 必须是 0-23 的小时")
		}
	}
	if patch.MinIntervalSec != nil && *patch.MinIntervalSec < 0 {
		return ProactiveConfig{}, fmt.Errorf("min_interval_sec 不能为负")
	}
	if patch.IntervalSec != nil && *patch.IntervalSec < 0 {
		return ProactiveConfig{}, fmt.Errorf("interval_sec 不能为负")
	}
	s.mu.Lock()
	if patch.QuietStart != nil {
		s.cfg.QuietStart = *patch.QuietStart
	}
	if patch.QuietEnd != nil {
		s.cfg.QuietEnd = *patch.QuietEnd
	}
	if patch.MinIntervalSec != nil {
		s.cfg.MinIntervalSec = *patch.MinIntervalSec
	}
	if patch.IntervalSec != nil {
		s.cfg.IntervalSec = *patch.IntervalSec
	}
	if patch.Enabled != nil {
		s.cfg.Enabled = *patch.Enabled
	}
	cfg := s.cfg
	persist := s.persist
	s.mu.Unlock()
	if persist != nil {
		if raw, err := json.Marshal(cfg); err == nil {
			persist("proactive_config", raw)
		}
	}
	return cfg, nil
}
