//go:build js && wasm

package main

// 交互兼容（interview / proactive / 工具审批）在浏览器 wasm 形态的接线。
// 逻辑全部在 internal/interaction 共享层，这里只做传输适配：
//
//   - RPC（经 __flintwayWasm.call）：
//     chat.interviewStart {goal, session_id?}
//     chat.interviewAnswer {interview_id, value}
//     chat.interviewJustDoIt {interview_id}
//     chat.interviewConfirmPlan {interview_id, approved, feedback?}
//     proactive.messages {since?}          离线补投（unix 秒）
//     proactive.trigger {reason, payload?} 手动触发
//     proactive.config.get / proactive.config.set
//     chat.submitConfirm {confirm_id, approved, reason?, always_allow?, fast_allow?}
//     chat.submitPlanApprove {plan_id, approved, feedback?}
//   - 订阅：__flintwayWasm.subscribeProactive(cb)，投递时 cb("proactive_message", json)。
//   - 持久化：经 onPersist 回调发 interviews / proactive_messages /
//     proactive_config 三种 kind，前端存 IndexedDB 后在 init payload 里
//     以 interviews / proactiveMessages / proactiveConfig 回注水合；
//     前端未接时退化为页面内内存存储（刷新丢失，功能不受影响）。
//
// 浏览器边界（proactive）：Engine 与定时检查 ticker 都活在页面内，
// 页面开着才运行、关页面即停，没有后台推送；投递时若 Notification
// 权限已授予会发系统通知，否则只走页面内订阅回调。

import (
	"context"
	"encoding/json"
	"fmt"
	"syscall/js"
	"time"

	agent2 "github.com/flint-way/core/agent"
	"github.com/flint-way/web/internal/interaction"
)

// persistInterviewStore 把访谈快照经 onPersist 交给前端 IndexedDB。
type persistInterviewStore struct {
	b       *wasmBridge
	initial []byte
}

func (s *persistInterviewStore) Load() ([]byte, error) { return s.initial, nil }

func (s *persistInterviewStore) Save(data []byte) error {
	s.b.emitPersistRaw("interviews", "store", string(data))
	return nil
}

// initInteractionServices 在 initBridge 中装配 interview/proactive 服务。
func (b *wasmBridge) initInteractionServices(p *initPayload) {
	completer := interaction.AgentCompleter{Agent: b.agent, HTTPClient: b.agent.Client}

	b.interviewSvc = interaction.NewInterviewService(completer, &persistInterviewStore{
		b:       b,
		initial: []byte(p.Interviews),
	})

	b.proactiveSvc = interaction.NewProactiveService(completer, b.deliverProactive)
	b.proactiveSvc.SetPersistHook(func(kind string, data []byte) {
		b.emitPersistRaw(kind, "store", string(data))
	})
	var msgs []interaction.ProactiveMessage
	if len(p.ProactiveMessages) > 0 {
		_ = json.Unmarshal(p.ProactiveMessages, &msgs)
	}
	var cfg *interaction.ProactiveConfig
	if len(p.ProactiveConfig) > 0 {
		var c interaction.ProactiveConfig
		if json.Unmarshal(p.ProactiveConfig, &c) == nil {
			cfg = &c
		}
	}
	b.proactiveSvc.Restore(msgs, cfg)
	b.proactiveSvc.Start()
	b.startProactiveTicker()
}

// startProactiveTicker 页面内定时检查：每 30 秒看一次配置，enabled 且
// 距上次定时触发满 interval_sec 时触发一次唤醒（门控在 Engine 内）。
// 关页面即停；shutdown 时取消。
func (b *wasmBridge) startProactiveTicker() {
	ctx, cancel := context.WithCancel(context.Background())
	b.proactiveCancel = cancel
	go func() {
		last := time.Now()
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				cfg := b.proactiveSvc.Config()
				if !cfg.Enabled || cfg.IntervalSec <= 0 {
					continue
				}
				if now.Sub(last) < time.Duration(cfg.IntervalSec)*time.Second {
					continue
				}
				last = now
				b.proactiveSvc.Trigger("定时检查",
					"看看有没有值得现在提醒用户的事（结合已有上下文判断）；没有就不要打扰。")
			}
		}
	}()
}

func (b *wasmBridge) stopInteractionServices() {
	if b.proactiveCancel != nil {
		b.proactiveCancel()
		b.proactiveCancel = nil
	}
	if b.proactiveSvc != nil {
		b.proactiveSvc.Stop()
	}
}

// addProactiveSubscriber 注册投递订阅回调（subscribeProactive）。
func (b *wasmBridge) addProactiveSubscriber(cb func(eventName, dataJSON string)) {
	b.proactiveSubMu.Lock()
	b.proactiveSubs = append(b.proactiveSubs, cb)
	b.proactiveSubMu.Unlock()
}

// deliverProactive 是 proactive 投递的 wasm 出口：订阅回调 + Notification API。
func (b *wasmBridge) deliverProactive(msg interaction.ProactiveMessage) {
	raw, err := json.Marshal(msg)
	if err != nil {
		return
	}
	b.proactiveSubMu.Lock()
	subs := append([]func(string, string){}, b.proactiveSubs...)
	b.proactiveSubMu.Unlock()
	for _, cb := range subs {
		cb("proactive_message", string(raw))
	}
	showBrowserNotification(msg.Title, msg.Body)
}

// showBrowserNotification 在权限已授予时发系统通知；无 Notification API
// 或未授权时静默跳过（不主动请求权限，避免打扰）。
func showBrowserNotification(title, body string) {
	defer func() { _ = recover() }()
	notification := js.Global().Get("Notification")
	if notification.IsUndefined() || notification.IsNull() {
		return
	}
	if notification.Get("permission").String() != "granted" {
		return
	}
	opts := js.Global().Get("Object").New()
	opts.Set("body", body)
	notification.New(title, opts)
}

// ---------------------------------------------------------------------------
// RPC 处理（handleCall 分发到这里）
// ---------------------------------------------------------------------------

func (b *wasmBridge) handleInteractionCall(ctx context.Context, method, payloadJSON string) (any, bool, error) {
	switch method {
	case "chat.interviewStart", "interview.start":
		var req struct {
			Goal      string `json:"goal"`
			SessionID string `json:"session_id,omitempty"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, true, err
		}
		resp, err := b.interviewSvc.Start(ctx, req.Goal, req.SessionID)
		return resp, true, err
	case "chat.interviewAnswer", "interview.answer":
		var req struct {
			InterviewID string `json:"interview_id"`
			Value       string `json:"value"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, true, err
		}
		resp, err := b.interviewSvc.Answer(ctx, req.InterviewID, req.Value)
		return resp, true, err
	case "chat.interviewJustDoIt", "interview.justDoIt":
		var req struct {
			InterviewID string `json:"interview_id"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, true, err
		}
		resp, err := b.interviewSvc.JustDoIt(ctx, req.InterviewID)
		return resp, true, err
	case "chat.interviewConfirmPlan", "interview.confirmPlan":
		var req struct {
			InterviewID string `json:"interview_id"`
			Approved    bool   `json:"approved"`
			Feedback    string `json:"feedback,omitempty"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, true, err
		}
		resp, err := b.interviewSvc.ConfirmPlan(ctx, req.InterviewID, req.Approved, req.Feedback)
		return resp, true, err

	case "proactive.messages":
		var req struct {
			Since int64 `json:"since,omitempty"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, true, err
		}
		if req.Since < 0 {
			return nil, true, fmt.Errorf("since 必须是 unix 秒时间戳")
		}
		return map[string]any{"messages": b.proactiveSvc.Messages(req.Since)}, true, nil
	case "proactive.trigger":
		var req struct {
			Reason  string `json:"reason"`
			Payload string `json:"payload,omitempty"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, true, err
		}
		return map[string]any{
			"ok":        true,
			"triggered": b.proactiveSvc.Trigger(req.Reason, req.Payload),
			"enabled":   b.proactiveSvc.Config().Enabled,
		}, true, nil
	case "proactive.config.get":
		return b.proactiveSvc.Config(), true, nil
	case "proactive.config.set":
		var patch interaction.ProactiveConfigPatch
		if err := decodeJSONPayload(payloadJSON, &patch); err != nil {
			return nil, true, err
		}
		cfg, err := b.proactiveSvc.SetConfig(patch)
		return cfg, true, err

	case "chat.submitConfirm":
		var req struct {
			ConfirmID   string `json:"confirm_id"`
			Approved    bool   `json:"approved"`
			Reason      string `json:"reason,omitempty"`
			AlwaysAllow bool   `json:"always_allow,omitempty"`
			FastAllow   bool   `json:"fast_allow,omitempty"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, true, err
		}
		return b.submitConfirm(req.ConfirmID, req.Approved, req.Reason, req.AlwaysAllow, req.FastAllow)
	case "chat.submitPlanApprove":
		var req struct {
			PlanID   string `json:"plan_id"`
			Approved bool   `json:"approved"`
			Feedback string `json:"feedback,omitempty"`
		}
		if err := decodeJSONPayload(payloadJSON, &req); err != nil {
			return nil, true, err
		}
		b.confirmMu.Lock()
		ch, ok := b.planApprovals[req.PlanID]
		if ok {
			delete(b.planApprovals, req.PlanID)
		}
		b.confirmMu.Unlock()
		if !ok {
			return nil, true, fmt.Errorf("规划审批请求已过期或不存在")
		}
		ch <- planDecision{approved: req.Approved, feedback: req.Feedback}
		return map[string]any{"ok": true}, true, nil
	}
	return nil, false, nil
}

type confirmDecision struct {
	approved    bool
	reason      string
	alwaysAllow bool
}

type confirmEntry struct {
	toolName string
	tier     string
	runner   *agent2.Agent
	ch       chan confirmDecision
}

type planDecision struct {
	approved bool
	feedback string
}

func (b *wasmBridge) submitConfirm(confirmID string, approved bool, reason string, alwaysAllow, fastAllow bool) (any, bool, error) {
	b.confirmMu.Lock()
	entry, ok := b.confirms[confirmID]
	if ok {
		delete(b.confirms, confirmID)
	}
	b.confirmMu.Unlock()
	if !ok {
		return nil, true, fmt.Errorf("审批请求已过期或不存在")
	}
	// L2_CRITICAL 不受始终允许/fast 放行影响，必须逐次审批（与 server 一致）。
	fastApplied := false
	if approved && alwaysAllow && entry.toolName != "" && entry.tier != agent2.RiskL2Critical {
		entry.runner.AllowToolForSession(entry.toolName)
	}
	if approved && fastAllow && entry.tier != agent2.RiskL2Critical {
		entry.runner.GrantFastL1ForSession()
		fastApplied = true
	}
	entry.ch <- confirmDecision{approved: approved, reason: reason, alwaysAllow: alwaysAllow}
	return map[string]any{
		"ok":              true,
		"session_allowed": entry.runner.GetSessionAllowed(),
		"fast_l1_granted": entry.runner.IsFastL1Granted(),
		"fast_l1_applied": fastApplied,
	}, true, nil
}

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

// streamInteractionHandler 构造完整的 InteractionHandler：confirm/plan/ask
// 三条通道齐全，事件经 send 投递到当前聊天流（与 server 形态同 payload）。
func (b *wasmBridge) streamInteractionHandler(runner *agent2.Agent, reqCtx context.Context, send func(eventName string, payload any)) agent2.InteractionHandler {
	reqDone := func() <-chan struct{} {
		if reqCtx == nil {
			return nil
		}
		return reqCtx.Done()
	}
	return agent2.InteractionFuncs{
		OnConfirmTool: func(confirmCtx context.Context, call agent2.ToolCall) (bool, string) {
			cid := fmt.Sprintf("cfm_%d", b.confirmID.Add(1))
			ch := make(chan confirmDecision, 1)
			risk := runner.EvaluateToolRisk(call)
			b.confirmMu.Lock()
			b.confirms[cid] = confirmEntry{toolName: call.Function.Name, tier: risk.Tier, runner: runner, ch: ch}
			b.confirmMu.Unlock()
			if send != nil {
				send("confirm", map[string]any{
					"confirm_id":      cid,
					"tool_call_id":    call.ID,
					"name":            call.Function.Name,
					"arguments":       call.Function.Arguments,
					"tier":            risk.Tier,
					"tier_label":      riskTierLabel(risk.Tier),
					"reason":          risk.Reason,
					"permission_mode": runner.GetPermissionMode(),
					"fast_l1_granted": runner.IsFastL1Granted(),
				})
			}
			cleanup := func() {
				b.confirmMu.Lock()
				delete(b.confirms, cid)
				b.confirmMu.Unlock()
			}
			select {
			case dec := <-ch:
				return dec.approved, dec.reason
			case <-confirmCtx.Done():
				cleanup()
				return false, "运行已中断或被新指令接管"
			case <-reqDone():
				cleanup()
				return false, "客户端已取消连接"
			case <-time.After(2 * time.Minute):
				cleanup()
				return false, "审批超时"
			}
		},
		OnApprovePlan: func(planCtx context.Context, plan string) (bool, string) {
			pid := fmt.Sprintf("plan_%d", b.confirmID.Add(1))
			ch := make(chan planDecision, 1)
			b.confirmMu.Lock()
			b.planApprovals[pid] = ch
			b.confirmMu.Unlock()
			if send != nil {
				send("plan", map[string]any{
					"plan_id": pid,
					"phase":   "approval_required",
					"plan":    plan,
				})
			}
			cleanup := func() {
				b.confirmMu.Lock()
				delete(b.planApprovals, pid)
				b.confirmMu.Unlock()
			}
			select {
			case dec := <-ch:
				return dec.approved, dec.feedback
			case <-planCtx.Done():
				cleanup()
				return false, "运行已中断"
			case <-reqDone():
				cleanup()
				return false, "客户端已取消连接"
			case <-time.After(3 * time.Minute):
				cleanup()
				return false, "规划审批超时"
			}
		},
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
			select {
			case resp := <-ch:
				return resp, nil
			case <-askCtx.Done():
				cleanup()
				return agent2.AskUserResponse{}, askCtx.Err()
			case <-reqDone():
				cleanup()
				return agent2.AskUserResponse{}, context.Canceled
			case <-time.After(10 * time.Minute):
				cleanup()
				return agent2.AskUserResponse{}, fmt.Errorf("等待用户回答超时")
			}
		},
	}
}
