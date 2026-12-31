package runtime

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	agent2 "github.com/flint-way/core/agent"
	"github.com/flint-way/core/memory"
)

const defaultWebSystemPrompt = `你是 Flintway Web 智能问答与知识助手。
你的运行环境是「零破坏面」的浏览器问答与知识空间：
- 你可以使用安全的只读与外部检索工具（联网搜索、网页正文阅读、本地 RAG 知识库检索、时间查询）、用户主动上传的文档（PDF/Markdown/TXT）和图片，以及 ask_user_question 工具。
- 当用户的需求存在关键歧义、缺少必要参数、或需要确认方案方向时，可以主动调用 ask_user_question 在当前回答中途暂停向用户提问（给出清晰的选项或输入框），等待用户回复后再在同一条回答中继续完成；切勿声称自己无法在中途暂停等待用户输入。
- 你无法也不应尝试修改本地文件、执行本地 Shell 命令或操作 Git 仓库。
- 定时任务（cron）、本地 stdio MCP、后台常驻唤醒在 web 形态做不到，需桌面端运行；远程 MCP 仅支持服务端开启 CORS 且走 OAuth PKCE 的服务。用户问到这些时如实说明并指路桌面端，不要假装已支持或已执行。
- 回答问题时保持准确、简洁、结构清晰；适合展示代码、图表（Mermaid）、Markdown 文档或结构化表格时，优先使用标准 Markdown 代码块或表格，以便右侧 Artifact 预览窗自动渲染。`

type Options struct {
	WorkDir          string
	EnableMemory     bool
	EnableRAG        bool
	EnableMultiAgent bool
	EnableMCP        bool
}

func DefaultOptions() Options {
	return Options{
		EnableMemory:     true,
		EnableRAG:        false,
		EnableMultiAgent: false,
		EnableMCP:        false,
	}
}

// WebRuntimeSettings 表示浏览器 Wasm 运行时可配置的外部工具与 RAG 选项。
type WebRuntimeSettings struct {
	SearchAPIURL     string `json:"search_api_url"`
	WebFetchProxyURL string `json:"web_fetch_proxy_url"`
	RAGForceTFIDF    bool   `json:"rag_force_tfidf"`
}

var (
	webSettingsMu sync.RWMutex
	webSettings   WebRuntimeSettings
)

// SetWebToolSettings 线程安全地更新运行时 Web 工具与 RAG 配置。
func SetWebToolSettings(s WebRuntimeSettings) WebRuntimeSettings {
	clean := WebRuntimeSettings{
		SearchAPIURL:     strings.TrimSpace(s.SearchAPIURL),
		WebFetchProxyURL: strings.TrimSpace(s.WebFetchProxyURL),
		RAGForceTFIDF:    s.RAGForceTFIDF,
	}
	webSettingsMu.Lock()
	webSettings = clean
	webSettingsMu.Unlock()
	return clean
}

// GetWebToolSettings 返回当前运行时 Web 工具与 RAG 配置副本。
func GetWebToolSettings() WebRuntimeSettings {
	webSettingsMu.RLock()
	defer webSettingsMu.RUnlock()
	return webSettings
}

// SyncRAGEmbedder 根据当前 Agent 生效模型端点与 forceTFIDF 配置同步 RAGStore.Embedder。
func SyncRAGEmbedder(ag *agent2.Agent, forceTFIDF bool) {
	if ag == nil {
		return
	}
	if ag.RAGStore == nil {
		ag.RAGStore = memory.NewRAGStore(nil)
	}
	ag.RAGStore.UseTFIDF = forceTFIDF
	baseURL := strings.TrimRight(strings.TrimSpace(ag.BaseUrl), "/")
	apiKey := strings.TrimSpace(ag.ApiKey)
	if baseURL == "" {
		ag.RAGStore.Embedder = nil
		return
	}
	ag.RAGStore.Embedder = &memory.OpenAIEmbeddingService{
		BaseURL: baseURL,
		APIKey:  apiKey,
		Model:   "text-embedding-3-small",
		Client:  &http.Client{Timeout: 30 * time.Second},
	}
}

// IsRAGEmbeddingActive 判断当前知识库是否处于有效向量检索模式（Embedder 非空、未强制 TF-IDF 且 BaseURL 非空）。
func IsRAGEmbeddingActive(store *memory.RAGStore) bool {
	if store == nil || store.UseTFIDF || store.Embedder == nil {
		return false
	}
	if emb, ok := store.Embedder.(*memory.OpenAIEmbeddingService); ok {
		return emb != nil && strings.TrimSpace(emb.BaseURL) != ""
	}
	return true
}

// IsWasmNetworkOrCORSError 判断错误是否属于浏览器 fetch / CORS / *url.Error 网络层异常。
func IsWasmNetworkOrCORSError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		return true
	}
	low := strings.ToLower(err.Error())
	for _, kw := range []string{
		"failed to fetch",
		"fetch() failed",
		"networkerror",
		"load failed",
		"cors",
		"access-control-allow-origin",
		"typeerror:",
	} {
		if strings.Contains(low, kw) {
			return true
		}
	}
	return false
}
