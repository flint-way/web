// Package interaction 是与传输无关的交互兼容共享层：反问式需求摸底
// （interview）、主动唤醒（proactive）与模型补全抽象。
//
// 同一份逻辑被两种形态共用：
//   - 浏览器 wasm 形态（主形态）：wasm bridge 把本包服务暴露为
//     chat.interview* / proactive.* RPC，模型调用走浏览器 fetch
//     （Go js/wasm 的 http Transport 即 fetch），存储走内存 +
//     前端 IndexedDB 持久化回调；页面关闭即停止（proactive 定时器、
//     Engine worker 都随页面生命周期消亡，无后台服务）。
//   - 本地 server 形态（兼容）：internal/server 的 HTTP handler 薄适配
//     本包，存储走用户配置目录文件，proactive 投递经 SSE 广播。
package interaction

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	agent2 "github.com/flint-way/core/agent"
	"github.com/flint-way/core/provider"
	"github.com/flint-way/core/types"
)

// Completer 是 interview Planner / proactive Runner 共用的模型补全抽象：
// 一次非流式调用，不进会话历史、不挂工具。
type Completer interface {
	// Configured 返回当前是否有可调用的模型配置（BaseUrl+Model；
	// ApiKey 可为空，兼容 Ollama 等本地免密端点）。
	Configured() bool
	Complete(ctx context.Context, system, user string) (string, error)
}

// AgentCompleter 用 Agent 当前的模型配置（BaseUrl/ApiKey/Model）经
// core/provider 发起补全。HTTPClient 可注入：wasm 形态传 Agent.Client
// （带 ctx 取消的 fetch Transport），server 形态传 nil 用默认客户端。
// Agent 指针在每次调用时读取字段，因此模型切换后自动跟随。
type AgentCompleter struct {
	Agent      *agent2.Agent
	HTTPClient *http.Client
}

func (c AgentCompleter) Configured() bool {
	return c.Agent != nil &&
		strings.TrimSpace(c.Agent.BaseUrl) != "" &&
		strings.TrimSpace(c.Agent.Model) != ""
}

// openAICompatBaseURL 把 Agent.BaseUrl 语义（主机根或含 /v1）归一为
// provider 语义，与 core agent 内部 openAIProviderBaseURL 保持一致。
func openAICompatBaseURL(baseURL string) string {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if base == "" || strings.HasSuffix(strings.ToLower(base), "/v1") ||
		strings.HasSuffix(strings.ToLower(base), "/chat/completions") {
		return base
	}
	return base + "/v1"
}

func (c AgentCompleter) Complete(ctx context.Context, system, user string) (string, error) {
	if !c.Configured() {
		return "", errors.New("未配置模型（Base URL / Model）")
	}
	prov := provider.NewOpenAI(provider.OpenAIConfig{
		BaseURL:    openAICompatBaseURL(c.Agent.BaseUrl),
		APIKey:     c.Agent.ApiKey,
		HTTPClient: c.HTTPClient,
	})
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	resp, err := prov.Complete(ctx, &provider.Request{
		Model:             c.Agent.Model,
		SystemBlocks:      []provider.SystemBlock{{Text: system}},
		Messages:          []types.Message{{Role: "user", Message: user}},
		HistoryCacheIndex: -1, // 单轮补全无滚动缓存断点（零值 0 会打在首条消息）
	})
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(resp.Message.Message), nil
}

// extractJSON 从模型输出中提取第一个 JSON 对象/数组（容忍代码围栏与前后缀文字）。
func extractJSON(raw string) string {
	raw = strings.TrimSpace(raw)
	raw = strings.TrimPrefix(raw, "```json")
	raw = strings.TrimPrefix(raw, "```")
	raw = strings.TrimSuffix(raw, "```")
	raw = strings.TrimSpace(raw)
	start := strings.IndexAny(raw, "{[")
	if start < 0 {
		return ""
	}
	open, closeCh := raw[start], byte('}')
	if open == '[' {
		closeCh = ']'
	}
	depth := 0
	inStr := false
	esc := false
	for i := start; i < len(raw); i++ {
		ch := raw[i]
		if inStr {
			switch {
			case esc:
				esc = false
			case ch == '\\':
				esc = true
			case ch == '"':
				inStr = false
			}
			continue
		}
		switch ch {
		case '"':
			inStr = true
		case open:
			depth++
		case closeCh:
			depth--
			if depth == 0 {
				return raw[start : i+1]
			}
		}
	}
	return ""
}
