package runtime

import (
	"context"
	"os"
	"strings"
	"time"

	agent2 "github.com/flint-way/core/agent"
	"github.com/flint-way/core/tool"

	"github.com/charmbracelet/log"
	"github.com/joho/godotenv"
)

const defaultWebSystemPrompt = `你是 Flintway Web 智能问答与知识助手。
你的运行环境是「零破坏面」的浏览器问答与知识空间：
- 你可以使用安全的只读与外部检索工具（联网搜索、网页正文阅读、本地 RAG 知识库检索、时间查询）、用户主动上传的文档（PDF/Markdown/TXT）和图片，以及 ask_user_question 工具。
- 当用户的需求存在关键歧义、缺少必要参数、或需要确认方案方向时，可以主动调用 ask_user_question 在当前回答中途暂停向用户提问（给出清晰的选项或输入框），等待用户回复后再在同一条回答中继续完成；切勿声称自己无法在中途暂停等待用户输入。
- 你无法也不应尝试修改本地文件、执行本地 Shell 命令或操作 Git 仓库。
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

func NewAgent(ctx context.Context, opts Options) (*agent2.Agent, error) {
	_ = godotenv.Load()

	ag := agent2.NewAgent()
	ag.Profile = "web"
	_ = ag.SetPermissionMode("readonly")

	allowPrivateNet := strings.TrimSpace(os.Getenv("HTTP_ALLOW_PRIVATE_NETWORK")) == "1"
	if err := ag.EnableModelStore(""); err != nil {
		log.Warn("模型持久化配置加载失败，将仅使用环境变量模型配置", "err", err)
	}
	if opts.WorkDir != "" {
		ag.WorkDir = opts.WorkDir
	}
	if strings.TrimSpace(os.Getenv("SYSTEM_PROMPT")) == "" {
		_ = ag.SetSystemPrompt(defaultWebSystemPrompt)
	}

	toolsCfg := LoadToolsConfig(ag.WorkDir, os.Getenv("TOOLS_CONFIG"))
	if opts.EnableMemory {
		if err := ag.EnableMemorySupport(""); err != nil {
			log.Warn("记忆功能初始化失败，将以无记忆模式运行", "err", err)
		}
	}
	// 默认初始化内存 RAGStore（无 Embedding Key 时自动降级为离线 TF-IDF），供全局持久知识库实时增量索引与检索。
	if ag.RAGStore == nil {
		embedder := agent2.NewOpenAIEmbeddingService(ag.BaseUrl, ag.ApiKey)
		store := agent2.NewRAGStore(embedder)
		if strings.TrimSpace(os.Getenv("RAG_FORCE_TFIDF")) == "1" {
			store.UseTFIDF = true
		}
		ag.RAGStore = store
	}
	if opts.EnableRAG || strings.TrimSpace(os.Getenv("ENABLE_RAG")) == "1" {
		go func() {
			ragCtx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
			defer cancel()
			if err := ag.EnableRAGSupport(ragCtx, ""); err != nil {
				log.Warn("RAG 后台异步初始化失败，将以无目录知识库模式运行", "err", err)
			}
		}()
	}

	// 零破坏面问答工具集：仅装配只读与外部检索能力，彻底移除本地写文件、Shell 与 Git 工具。
	safeWebTools := []tool.Tool{
		&WebTimeTool{},
		&WebSearchTool{},
		&WebFetchTool{AllowPrivateNetwork: allowPrivateNet},
		&WebKnowledgeSearchTool{Agent: ag},
		agent2.NewUpdateStepsTool(ag),
		agent2.NewTodoWriteTool(ag),
		agent2.NewAskUserTool(ag),
	}
	for _, t := range safeWebTools {
		if toolsCfg.IsDisabled(t.Definition().Name) {
			continue
		}
		_ = ag.Register(t)
	}
	if toolsCfg.Risky != nil {
		ag.SetRiskyTools(*toolsCfg.Risky)
	}

	ag.EnableSkills()
	ag.EnableExperiences("", ag.WorkDir)
	ag.EnableModelFailover(60 * time.Second)
	return ag, nil
}
