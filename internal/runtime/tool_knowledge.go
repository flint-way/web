package runtime

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	agent2 "github.com/flint-way/core/agent"
	"github.com/flint-way/core/tool"
)

// WebKnowledgeSearchTool 在零破坏面 Web 环境中按需检索全局持久化 RAG 知识库。
type WebKnowledgeSearchTool struct {
	Agent *agent2.Agent
}

var _ tool.Tool = (*WebKnowledgeSearchTool)(nil)
var _ tool.MetadataProvider = (*WebKnowledgeSearchTool)(nil)

func (t *WebKnowledgeSearchTool) Metadata() tool.ToolMetadata {
	return tool.ToolMetadata{
		Category: tool.CategoryRead,
		ReadOnly: true,
	}
}

func (t *WebKnowledgeSearchTool) Definition() tool.ToolDefinition {
	return tool.ToolDefinition{
		Name:        "search_knowledge",
		Description: "检索全局持久化知识库（用户通过 Web 上传的 PDF / Markdown / TXT 文档与笔记）。当用户问题涉及已上传的知识库资料、文档规范或历史笔记时调用。",
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"query": map[string]any{
					"type":        "string",
					"description": "检索关键词或自然语言问题",
				},
				"top_k": map[string]any{
					"type":        "integer",
					"description": "返回最相关的文档片段数，默认 4，最大 8",
				},
			},
			"required": []string{"query"},
		},
	}
}

func (t *WebKnowledgeSearchTool) Execute(ctx context.Context, argument string) (string, error) {
	var args struct {
		Query string `json:"query"`
		TopK  int    `json:"top_k,omitempty"`
	}
	if err := json.Unmarshal([]byte(argument), &args); err != nil {
		return "", fmt.Errorf("参数解析失败: %w", err)
	}
	args.Query = strings.TrimSpace(args.Query)
	if args.Query == "" {
		return "", fmt.Errorf("query 不能为空")
	}
	if t.Agent == nil || t.Agent.RAGStore == nil || t.Agent.RAGStore.ChunkCount() == 0 {
		return "当前全局知识库为空，用户尚未上传任何知识库文档。", nil
	}
	topK := args.TopK
	if topK <= 0 {
		topK = 4
	}
	if topK > 8 {
		topK = 8
	}
	chunks, scores, err := t.Agent.RAGStore.Search(ctx, args.Query, topK)
	if err != nil {
		return "", fmt.Errorf("知识库检索失败: %w", err)
	}
	if len(chunks) == 0 {
		return "知识库中未检索到与该问题足够相关的片段。", nil
	}
	var sb strings.Builder
	fmt.Fprintf(&sb, "检索到 %d 条全局知识库片段（回答时请明确标注来源文档名）：\n", len(chunks))
	for i, c := range chunks {
		fmt.Fprintf(&sb, "\n--- 来源 %d：%s（相关度 %.3f）---\n%s\n", i+1, c.Source, scores[i], c.Text)
	}
	return sb.String(), nil
}
