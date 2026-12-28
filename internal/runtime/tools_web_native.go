//go:build !js || !wasm

package runtime

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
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
	return parseCustomSearchResponse(body, q, limit)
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
	return formatFetchedPage(resp.Request.URL.String(), resp.StatusCode, ct, raw, maxChars), nil
}

func validatePublicHost(ctx context.Context, host string) error {
	ip, h, err := validateLiteralPublicHost(host)
	if err != nil {
		return err
	}
	if ip != nil {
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
