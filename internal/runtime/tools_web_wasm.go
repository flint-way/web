//go:build js && wasm

package runtime

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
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

	endpoint := strings.TrimSpace(GetWebToolSettings().SearchAPIURL)
	if endpoint == "" {
		return "", fmt.Errorf("浏览器 Wasm 沙箱受跨域（CORS）限制，无法直接抓取搜索引擎页面；请在「设置 -> Web 运行时配置」中填写支持 CORS 的搜索 API 地址（search_api_url，如 SearXNG JSON 接口）后再使用联网搜索")
	}
	u, err := url.Parse(endpoint)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("search_api_url 无效，请填写以 http:// 或 https:// 开头的合法搜索接口地址")
	}
	qs := u.Query()
	qs.Set("q", q)
	qs.Set("format", "json")
	u.RawQuery = qs.Encode()

	client := s.Client
	if client == nil {
		client = &http.Client{Timeout: 15 * time.Second}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		if IsWasmNetworkOrCORSError(err) {
			return "", fmt.Errorf("联网搜索请求被浏览器拦截或网络不可达（CORS/网络异常）：请确认 search_api_url（%s）已开启 Access-Control-Allow-Origin 跨域响应头。原始错误: %w", u.Host, err)
		}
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
		// js/wasm 不支持 net.DefaultResolver.LookupIPAddr，仅执行 URL scheme 与字面量主机/IP 检查
		if _, _, err := validateLiteralPublicHost(u.Hostname()); err != nil {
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

	fetchURL := u.String()
	proxy := strings.TrimSpace(GetWebToolSettings().WebFetchProxyURL)
	proxied := false
	if proxy != "" {
		built, err := buildProxyFetchURL(proxy, fetchURL)
		if err != nil {
			return "", err
		}
		fetchURL = built
		proxied = true
	}

	client := f.Client
	if client == nil {
		client = &http.Client{
			Timeout: 15 * time.Second,
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				if len(via) >= 5 {
					return fmt.Errorf("重定向次数过多")
				}
				if !f.AllowPrivateNetwork && !proxied {
					_, _, err := validateLiteralPublicHost(req.URL.Hostname())
					return err
				}
				return nil
			},
		}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fetchURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5")

	resp, err := client.Do(req)
	if err != nil {
		if IsWasmNetworkOrCORSError(err) {
			if proxied {
				return "", fmt.Errorf("通过网页抓取代理（web_fetch_proxy_url）请求失败（CORS/网络异常）：请确认代理服务正常运行且允许浏览器跨域访问。原始错误: %w", err)
			}
			return "", fmt.Errorf("网页抓取被浏览器 CORS 策略拦截或网络不可达（目标站点未返回 Access-Control-Allow-Origin）：请在「设置 -> Web 运行时配置」中填写支持 CORS 的网页代理地址（web_fetch_proxy_url）。原始错误: %w", err)
		}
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
	finalURL := u.String()
	if !proxied && resp.Request != nil && resp.Request.URL != nil {
		finalURL = resp.Request.URL.String()
	}
	return formatFetchedPage(finalURL, resp.StatusCode, ct, raw, maxChars), nil
}

func buildProxyFetchURL(proxy, targetURL string) (string, error) {
	if strings.Contains(proxy, "{url}") {
		resolved := strings.ReplaceAll(proxy, "{url}", url.QueryEscape(targetURL))
		pu, err := url.Parse(resolved)
		if err != nil || (pu.Scheme != "http" && pu.Scheme != "https") || pu.Host == "" {
			return "", fmt.Errorf("web_fetch_proxy_url 无效")
		}
		return resolved, nil
	}
	pu, err := url.Parse(proxy)
	if err != nil || (pu.Scheme != "http" && pu.Scheme != "https") || pu.Host == "" {
		return "", fmt.Errorf("web_fetch_proxy_url 无效，请填写以 http:// 或 https:// 开头的代理地址")
	}
	if strings.HasSuffix(proxy, "=") || strings.HasSuffix(proxy, "?") || strings.HasSuffix(proxy, "&") {
		return proxy + url.QueryEscape(targetURL), nil
	}
	qs := pu.Query()
	qs.Set("url", targetURL)
	pu.RawQuery = qs.Encode()
	return pu.String(), nil
}
