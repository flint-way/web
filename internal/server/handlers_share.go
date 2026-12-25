package server

import (
	"fmt"
	"net/http"
	"strings"
	"time"
)

func formatSessionMarkdown(title string, msgs []viewMsg, hideReasoning, hideImages bool) string {
	var sb strings.Builder
	if strings.TrimSpace(title) == "" {
		title = "Flintway 会话记录"
	}
	fmt.Fprintf(&sb, "# %s\n\n", title)
	fmt.Fprintf(&sb, "> 导出时间：%s\n\n", time.Now().Format("2006-01-02 15:04:05"))

	for _, m := range msgs {
		switch m.Role {
		case "user":
			sb.WriteString("## 用户\n\n")
			if len(m.Attachments) > 0 {
				names := make([]string, 0, len(m.Attachments))
				for _, att := range m.Attachments {
					if att.Name == "" {
						continue
					}
					if !hideImages && strings.HasPrefix(strings.ToLower(att.Mime), "image/") && att.URL != "" {
						fmt.Fprintf(&sb, "![%s](%s)\n\n", att.Name, att.URL)
						continue
					}
					names = append(names, "`"+att.Name+"`")
				}
				if len(names) > 0 {
					fmt.Fprintf(&sb, "_附件：%s_\n\n", strings.Join(names, "、"))
				}
			}
			sb.WriteString(strings.TrimSpace(m.Content))
			sb.WriteString("\n\n")
		case "assistant":
			sb.WriteString("## Flintway\n\n")
			if !hideReasoning && strings.TrimSpace(m.Reasoning) != "" {
				sb.WriteString("<details><summary>思考过程</summary>\n\n")
				sb.WriteString(strings.TrimSpace(m.Reasoning))
				sb.WriteString("\n\n</details>\n\n")
			}
			sb.WriteString(strings.TrimSpace(m.Content))
			sb.WriteString("\n\n")
		}
	}
	return sb.String()
}

// handleExportSessionMarkdown 导出指定会话为 Markdown 文本文件（支持 hide_reasoning / hide_images 脱敏参数）。
func (s *Server) handleExportSessionMarkdown(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "缺少会话 id"})
		return
	}
	msgs, err := s.agent.GetSessionMessages(id)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]interface{}{"error": err.Error()})
		return
	}
	title := id
	if s.agent.MemoryStore != nil {
		if se, ok := s.agent.MemoryStore.Get(id); ok && strings.TrimSpace(se.Title) != "" {
			title = se.Title
		}
	}
	q := r.URL.Query()
	hideReasoning := q.Get("hide_reasoning") == "1" || q.Get("hide_reasoning") == "true"
	hideImages := q.Get("hide_images") == "1" || q.Get("hide_images") == "true"

	md := formatSessionMarkdown(title, buildViewMessages(msgs), hideReasoning, hideImages)
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="flintway-session.md"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(md))
}
