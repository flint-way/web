package runtime

import (
	"encoding/json"
	"fmt"
	"html"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"context"

	"github.com/flint-way/core/tool"
)

// WebTimeTool 只读时间工具，返回当前本地时间与 UTC 时间。
type WebTimeTool struct{}

func (t *WebTimeTool) Definition() tool.ToolDefinition {
	return tool.ToolDefinition{
		Name:        "get_time",
		Description: "获取当前日期、时间与时区信息（只读）",
		Parameters: map[string]any{
			"type":       "object",
			"properties": map[string]any{},
		},
	}
}

func (t *WebTimeTool) Metadata() tool.ToolMetadata {
	return tool.ToolMetadata{
		Category:    tool.CategoryRead,
		ReadOnly:    true,
		SideEffect:  false,
		MutatesFS:   false,
		DefaultTier: "L0_SAFE",
	}
}

func (t *WebTimeTool) Execute(_ context.Context, _ string) (string, error) {
	now := time.Now()
	zone, offset := now.Zone()
	payload := map[string]any{
		"local":          now.Format(time.RFC3339),
		"utc":            now.UTC().Format(time.RFC3339),
		"weekday":        now.Weekday().String(),
		"timezone":       zone,
		"offset_seconds": offset,
		"unix":           now.Unix(),
	}
	b, _ := json.Marshal(payload)
	return string(b), nil
}

// WebSearchTool 联网搜索工具（零本地副作用）。
type WebSearchTool struct {
	Client *http.Client
}

func (s *WebSearchTool) Definition() tool.ToolDefinition {
	return tool.ToolDefinition{
		Name:        "search",
		Description: "联网搜索最新公开资料，返回标题、链接与摘要列表（只读，无本地副作用）",
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"query": map[string]any{
					"type":        "string",
					"description": "要搜索的关键词或问题",
				},
				"max_results": map[string]any{
					"type":        "integer",
					"description": "返回结果上限（1-10，默认 5）",
				},
			},
			"required": []string{"query"},
		},
	}
}

func (s *WebSearchTool) Metadata() tool.ToolMetadata {
	return tool.ToolMetadata{
		Category:    tool.CategoryNetwork,
		ReadOnly:    true,
		SideEffect:  false,
		MutatesFS:   false,
		DefaultTier: "L0_SAFE",
	}
}

// WebFetchTool 只读网页正文阅读工具，内置 SSRF 保护。
type WebFetchTool struct {
	AllowPrivateNetwork bool
	Client              *http.Client
}

func (f *WebFetchTool) Definition() tool.ToolDefinition {
	return tool.ToolDefinition{
		Name:        "web_fetch",
		Description: "只读抓取指定 HTTP/HTTPS 网页并提取标题与正文文本（自动过滤脚本与样式，默认禁止访问内网地址）",
		Parameters: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"url": map[string]any{
					"type":        "string",
					"description": "要阅读的网页 URL（仅支持 http:// 或 https://）",
				},
				"max_chars": map[string]any{
					"type":        "integer",
					"description": "返回正文最大字符数（默认 12000，上限 32000）",
				},
			},
			"required": []string{"url"},
		},
	}
}

func (f *WebFetchTool) Metadata() tool.ToolMetadata {
	return tool.ToolMetadata{
		Category:    tool.CategoryNetwork,
		ReadOnly:    true,
		SideEffect:  false,
		MutatesFS:   false,
		DefaultTier: "L0_SAFE",
	}
}

type webSearchItem struct {
	Title   string `json:"title"`
	URL     string `json:"url"`
	Snippet string `json:"snippet"`
}

var (
	reDDGLink    = regexp.MustCompile(`(?is)<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>(.*?)</a>`)
	reDDGSnippet = regexp.MustCompile(`(?is)<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>(.*?)</a>|<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>(.*?)</div>`)
	reTitleTag   = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	reNoiseBlock = regexp.MustCompile(`(?is)<(script|style|noscript|svg|iframe)[^>]*>.*?</(script|style|noscript|svg|iframe)>`)
	reBlockTag   = regexp.MustCompile(`(?i)</?(p|div|section|article|header|footer|h[1-6]|li|tr|br|hr|blockquote|pre)[^>]*>`)
	reAnyTag     = regexp.MustCompile(`(?s)<[^>]+>`)
	reMultiBlank = regexp.MustCompile(`\n{3,}`)
	reSpaces     = regexp.MustCompile(`[ \t\f\r]+`)
)

func parseCustomSearchResponse(body []byte, q string, limit int) (string, error) {
	var parsed struct {
		Results []struct {
			Title   string `json:"title"`
			URL     string `json:"url"`
			Content string `json:"content"`
			Snippet string `json:"snippet"`
		} `json:"results"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return string(body), nil
	}
	items := make([]webSearchItem, 0, min(limit, len(parsed.Results)))
	for _, r := range parsed.Results {
		if len(items) >= limit {
			break
		}
		snip := strings.TrimSpace(r.Snippet)
		if snip == "" {
			snip = strings.TrimSpace(r.Content)
		}
		items = append(items, webSearchItem{
			Title:   strings.TrimSpace(r.Title),
			URL:     strings.TrimSpace(r.URL),
			Snippet: snip,
		})
	}
	out, _ := json.Marshal(map[string]any{"query": q, "results": items})
	return string(out), nil
}

func formatFetchedPage(finalURL string, statusCode int, ct string, raw []byte, maxChars int) string {
	title := ""
	text := string(raw)
	if strings.Contains(ct, "html") || strings.Contains(strings.ToLower(text[:min(512, len(text))]), "<html") {
		if m := reTitleTag.FindStringSubmatch(text); len(m) > 1 {
			title = cleanHTMLText(m[1])
		}
		text = extractReadableHTML(text)
	} else {
		text = strings.TrimSpace(strings.ReplaceAll(text, "\r\n", "\n"))
	}

	truncated := false
	runes := []rune(text)
	if len(runes) > maxChars {
		text = string(runes[:maxChars]) + "\n... [正文过长已截断]"
		truncated = true
	}

	out, _ := json.Marshal(map[string]any{
		"url":          finalURL,
		"status":       statusCode,
		"content_type": ct,
		"title":        title,
		"truncated":    truncated,
		"content":      text,
	})
	return string(out)
}

func validateLiteralPublicHost(host string) (net.IP, string, error) {
	h := strings.TrimSpace(strings.Trim(host, "[]"))
	if h == "" {
		return nil, "", fmt.Errorf("目标主机不能为空")
	}
	low := strings.ToLower(h)
	if low == "localhost" || strings.HasSuffix(low, ".local") || strings.HasSuffix(low, ".internal") {
		return nil, h, fmt.Errorf("安全策略禁止访问本机或内网地址: %s", h)
	}
	if ip := net.ParseIP(h); ip != nil {
		if isBlockedIP(ip) {
			return ip, h, fmt.Errorf("安全策略禁止访问私网或环回 IP: %s", h)
		}
		return ip, h, nil
	}
	return nil, h, nil
}

func isBlockedIP(ip net.IP) bool {
	return ip.IsLoopback() ||
		ip.IsPrivate() ||
		ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() ||
		ip.IsMulticast() ||
		ip.IsUnspecified()
}

func unwrapDDGRedirect(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return rawURL
	}
	if uddg := u.Query().Get("uddg"); uddg != "" {
		return uddg
	}
	if strings.HasPrefix(rawURL, "//") {
		return "https:" + rawURL
	}
	return rawURL
}

func extractReadableHTML(raw string) string {
	s := reNoiseBlock.ReplaceAllString(raw, " ")
	s = reBlockTag.ReplaceAllString(s, "\n")
	s = reAnyTag.ReplaceAllString(s, " ")
	s = html.UnescapeString(s)
	lines := strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
	cleaned := make([]string, 0, len(lines))
	for _, ln := range lines {
		ln = strings.TrimSpace(reSpaces.ReplaceAllString(ln, " "))
		if ln != "" {
			cleaned = append(cleaned, ln)
		}
	}
	return strings.TrimSpace(reMultiBlank.ReplaceAllString(strings.Join(cleaned, "\n"), "\n\n"))
}

func cleanHTMLText(raw string) string {
	s := reAnyTag.ReplaceAllString(raw, " ")
	s = html.UnescapeString(s)
	return strings.TrimSpace(reSpaces.ReplaceAllString(s, " "))
}
