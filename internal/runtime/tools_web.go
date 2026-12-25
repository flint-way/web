package runtime

import (
	"context"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/flint-way/core/tool"
)

// WebTimeTool 只读时间工具，返回服务器当前本地时间与 UTC 时间。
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

func (s *WebSearchTool) Execute(ctx context.Context, argument string) (string, error) {
	var args struct {
		Query      string `json:"query"`
		MaxResults int    `json:"max_results"`
	}
	if err := json.Unmarshal([]byte(argument), &args); err != nil {
		return "", fmt.Errorf("参数解析失败: %w", err)
	}
	q := strings.TrimSpace(args.Query)
	if q == "" {
		return "", fmt.Errorf("query 不能为空")
	}
	limit := args.MaxResults
	if limit <= 0 {
		limit = 5
	}
	if limit > 10 {
		limit = 10
	}

	client := s.Client
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}

	if custom := strings.TrimSpace(os.Getenv("SEARCH_API_URL")); custom != "" {
		return s.searchCustomEndpoint(ctx, client, custom, q, limit)
	}
	return s.searchDuckDuckGo(ctx, client, q, limit)
}

func (s *WebSearchTool) searchCustomEndpoint(ctx context.Context, client *http.Client, endpoint, q string, limit int) (string, error) {
	u, err := url.Parse(endpoint)
	if err != nil {
		return "", fmt.Errorf("SEARCH_API_URL 无效: %w", err)
	}
	qs := u.Query()
	qs.Set("q", q)
	qs.Set("format", "json")
	u.RawQuery = qs.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Flintway-Web/1.0")
	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("搜索请求失败: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return "", err
	}
	if resp.StatusCode >= 400 {
		return "", fmt.Errorf("搜索服务返回 HTTP %d", resp.StatusCode)
	}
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

func (s *WebSearchTool) searchDuckDuckGo(ctx context.Context, client *http.Client, q string, limit int) (string, error) {
	endpoint := "https://html.duckduckgo.com/html/?q=" + url.QueryEscape(q)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; Flintway-Web/1.0)")
	req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")

	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("联网搜索失败: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return "", err
	}
	if resp.StatusCode >= 400 {
		return "", fmt.Errorf("搜索引擎返回 HTTP %d", resp.StatusCode)
	}

	htmlText := string(raw)
	linkMatches := reDDGLink.FindAllStringSubmatch(htmlText, limit*2)
	snipMatches := reDDGSnippet.FindAllStringSubmatch(htmlText, limit*2)

	items := make([]webSearchItem, 0, limit)
	for i, m := range linkMatches {
		if len(items) >= limit {
			break
		}
		href := unwrapDDGRedirect(cleanHTMLText(m[1]))
		title := cleanHTMLText(m[2])
		snippet := ""
		if i < len(snipMatches) {
			s1 := strings.TrimSpace(snipMatches[i][1])
			if s1 == "" {
				s1 = strings.TrimSpace(snipMatches[i][2])
			}
			snippet = cleanHTMLText(s1)
		}
		if title == "" && href == "" {
			continue
		}
		items = append(items, webSearchItem{
			Title:   title,
			URL:     href,
			Snippet: snippet,
		})
	}

	out, _ := json.Marshal(map[string]any{
		"query":   q,
		"count":   len(items),
		"results": items,
	})
	return string(out), nil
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

func (f *WebFetchTool) Execute(ctx context.Context, argument string) (string, error) {
	var args struct {
		URL      string `json:"url"`
		MaxChars int    `json:"max_chars"`
	}
	if err := json.Unmarshal([]byte(argument), &args); err != nil {
		return "", fmt.Errorf("参数解析失败: %w", err)
	}
	target := strings.TrimSpace(args.URL)
	if target == "" {
		return "", fmt.Errorf("url 不能为空")
	}
	u, err := url.Parse(target)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("仅支持合法的 http/https URL")
	}
	if !f.AllowPrivateNetwork {
		if err := validatePublicHost(ctx, u.Hostname()); err != nil {
			return "", err
		}
	}

	maxChars := args.MaxChars
	if maxChars <= 0 {
		maxChars = 12000
	}
	if maxChars > 32000 {
		maxChars = 32000
	}

	client := f.Client
	if client == nil {
		client = &http.Client{
			Timeout: 15 * time.Second,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				if len(via) >= 5 {
					return fmt.Errorf("重定向次数过多")
				}
				if !f.AllowPrivateNetwork {
					return validatePublicHost(req.Context(), req.URL.Hostname())
				}
				return nil
			},
		}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; Flintway-Web/1.0)")
	req.Header.Set("Accept", "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5")

	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("抓取网页失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return "", fmt.Errorf("目标网页返回 HTTP %d", resp.StatusCode)
	}

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return "", fmt.Errorf("读取网页内容失败: %w", err)
	}

	ct := strings.ToLower(resp.Header.Get("Content-Type"))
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
		"url":          resp.Request.URL.String(),
		"status":       resp.StatusCode,
		"content_type": ct,
		"title":        title,
		"truncated":    truncated,
		"content":      text,
	})
	return string(out), nil
}

func validatePublicHost(ctx context.Context, host string) error {
	h := strings.TrimSpace(strings.Trim(host, "[]"))
	if h == "" {
		return fmt.Errorf("目标主机不能为空")
	}
	low := strings.ToLower(h)
	if low == "localhost" || strings.HasSuffix(low, ".local") || strings.HasSuffix(low, ".internal") {
		return fmt.Errorf("安全策略禁止访问本机或内网地址: %s", h)
	}
	if ip := net.ParseIP(h); ip != nil {
		if isBlockedIP(ip) {
			return fmt.Errorf("安全策略禁止访问私网或环回 IP: %s", h)
		}
		return nil
	}
	ips, err := net.DefaultResolver.LookupIPAddr(ctx, h)
	if err != nil {
		return fmt.Errorf("域名解析失败: %w", err)
	}
	for _, ipa := range ips {
		if isBlockedIP(ipa.IP) {
			return fmt.Errorf("安全策略禁止访问解析到私网的地址: %s", h)
		}
	}
	return nil
}

func isBlockedIP(ip net.IP) bool {
	return ip.IsLoopback() ||
		ip.IsPrivate() ||
		ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() ||
		ip.IsMulticast() ||
		ip.IsUnspecified()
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
