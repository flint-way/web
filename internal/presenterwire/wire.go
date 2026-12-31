// Package presenterwire 把 core presenter 产生端桥接到 web 的
// 流事件通道：wasm 与 server 两种形态共用，前端只吃
// PresenterUpdate 增量（事件名 presenter）薄渲染审批队列/
// 排队打断/步骤树/错误卡，不再各写一份状态机映射。
//
// 冷热分离：桥只归约离散语义事件，流式 chunk/reasoning delta
// 永不进投影；正文与工具参数走引用制，完整内容经原
// confirm/plan/ask_user 事件回源（审批 ID = 工具 call ID，
// 前端按 tool_call_id 对账；计划/反问按队首对账）。
//
// 快照落盘：Store 缺省取 core store.Bundle.Presenter；web
// 形态无本地 sqlite 时为 nil，只做实时投影，快照随
// PresenterUpdate 发给前端存浏览器本地（清缓存即丢，跨设备
// 历史投影需桌面端——诚实降级，不假装落盘）。
package presenterwire

import (
	agent2 "github.com/flint-way/core/agent"
)

// Attach 在 runner 上启用 presenter 桥并把增量转发到 send。
// 返回退订函数，流结束时调用。send 必须快速非阻塞（与事件
// 总线同一约束）：wasm/server 的 sendEvent 只做 marshal+投递。
func Attach(runner *agent2.Agent, send func(eventName string, payload any)) func() {
	if runner == nil || send == nil {
		return func() {}
	}
	runner.EnablePresenter(agent2.PresenterConfig{})
	return runner.SubscribePresenter(func(upd agent2.PresenterUpdate) {
		send("presenter", upd)
	})
}
