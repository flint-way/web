package server

import (
	"bytes"
	"compress/zlib"
	"io"
	"regexp"
	"strings"
	"unicode/utf8"
)

var (
	rePDFStream  = regexp.MustCompile(`(?s)stream\r?\n(.*?)\r?\nendstream`)
	rePDFTextObj = regexp.MustCompile(`(?s)BT\s+(.*?)\s+ET`)
	rePDFParen   = regexp.MustCompile(`\((?:\\.|[^\\()])*\)`)
)

func isUploadedTextDoc(ext, mimeType string) bool {
	switch strings.ToLower(ext) {
	case ".txt", ".md", ".markdown", ".json", ".csv", ".tsv", ".yaml", ".yml", ".xml", ".html", ".htm", ".log", ".ini", ".toml", ".sql", ".go", ".py", ".js", ".ts", ".tsx", ".jsx", ".css":
		return true
	}
	low := strings.ToLower(mimeType)
	return strings.HasPrefix(low, "text/") ||
		low == "application/json" ||
		low == "application/xml" ||
		low == "application/javascript" ||
		low == "application/x-yaml"
}

// extractPDFText 使用纯 Go 轻量解析 PDF 文本流（支持明文流与 FlateDecode/zlib 压缩流）。
func extractPDFText(data []byte) string {
	if !bytes.HasPrefix(data, []byte("%PDF")) {
		return ""
	}
	var chunks []string
	matches := rePDFStream.FindAllSubmatch(data, -1)
	for _, m := range matches {
		if len(m) < 2 {
			continue
		}
		stream := m[1]
		if inflated, ok := tryPDFZlibInflate(stream); ok {
			stream = inflated
		}
		if text := extractTextFromPDFContent(stream); text != "" {
			chunks = append(chunks, text)
		}
	}
	if len(chunks) == 0 {
		if text := extractTextFromPDFContent(data); text != "" {
			chunks = append(chunks, text)
		}
	}
	out := strings.TrimSpace(strings.Join(chunks, "\n"))
	const maxRunes = 60000
	if runes := []rune(out); len(runes) > maxRunes {
		out = string(runes[:maxRunes]) + "\n... [PDF 文本过长已截断]"
	}
	return out
}

func tryPDFZlibInflate(raw []byte) ([]byte, bool) {
	if len(raw) < 2 {
		return nil, false
	}
	r, err := zlib.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, false
	}
	defer r.Close()
	out, err := io.ReadAll(io.LimitReader(r, 4<<20))
	if err != nil || len(out) == 0 {
		return nil, false
	}
	return out, true
}

func extractTextFromPDFContent(content []byte) string {
	blocks := rePDFTextObj.FindAllSubmatch(content, -1)
	if len(blocks) == 0 {
		return ""
	}
	var lines []string
	for _, blk := range blocks {
		if len(blk) < 2 {
			continue
		}
		tokens := rePDFParen.FindAll(blk[1], -1)
		if len(tokens) == 0 {
			continue
		}
		var sb strings.Builder
		for _, tok := range tokens {
			s := unescapePDFString(string(tok[1 : len(tok)-1]))
			if s != "" {
				sb.WriteString(s)
			}
		}
		if line := strings.TrimSpace(sb.String()); line != "" {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines, "\n")
}

func unescapePDFString(s string) string {
	var out strings.Builder
	out.Grow(len(s))
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			i++
			switch s[i] {
			case 'n':
				out.WriteByte('\n')
			case 'r':
				out.WriteByte('\r')
			case 't':
				out.WriteByte('\t')
			case '(', ')', '\\':
				out.WriteByte(s[i])
			default:
				out.WriteByte(s[i])
			}
			continue
		}
		out.WriteByte(s[i])
	}
	res := out.String()
	if !utf8.ValidString(res) {
		res = strings.ToValidUTF8(res, "")
	}
	return res
}
