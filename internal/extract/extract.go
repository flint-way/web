package extract

import (
	"bytes"
	"compress/zlib"
	"encoding/base64"
	"fmt"
	"io"
	"mime"
	"net/http"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"

	agent2 "github.com/flint-way/core/agent"
)

var (
	rePDFStream  = regexp.MustCompile(`(?s)stream\r?\n(.*?)\r?\nendstream`)
	rePDFTextObj = regexp.MustCompile(`(?s)BT\s+(.*?)\s+ET`)
	rePDFParen   = regexp.MustCompile(`\((?:\\.|[^\\()])*\)`)
)

// AttachmentItem 与前端 Attachment 和 /api/upload 响应结构保持一致。
type AttachmentItem struct {
	Kind      agent2.AttachmentKind `json:"kind"`
	URL       string                `json:"url,omitempty"`
	Name      string                `json:"name"`
	Mime      string                `json:"mime"`
	Text      string                `json:"text,omitempty"`
	SizeBytes int64                 `json:"size_bytes"`
}

// IsUploadedTextDoc 判断扩展名或 MIME 类型是否属于可直接提取文本的文档。
func IsUploadedTextDoc(ext, mimeType string) bool {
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

// ExtractPDFText 使用纯 Go 轻量解析 PDF 文本流（支持明文流与 FlateDecode/zlib 压缩流）。
func ExtractPDFText(data []byte) string {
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

func resolveMimeType(filename, providedMime string, data []byte) (ext string, mimeType string) {
	ext = strings.ToLower(filepath.Ext(filename))
	mimeType = strings.TrimSpace(providedMime)
	if mimeType == "" {
		mimeType = mime.TypeByExtension(ext)
	}
	if mimeType == "" && len(data) > 0 {
		mimeType = http.DetectContentType(data)
	}
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	if idx := strings.Index(mimeType, ";"); idx > 0 {
		mimeType = strings.TrimSpace(mimeType[:idx])
	}
	return ext, mimeType
}

// ProcessUploadedFile 处理聊天附件上传，生成图片 DataURL 或提取文档/PDF 文本。
func ProcessUploadedFile(filename, providedMime string, data []byte) AttachmentItem {
	ext, mimeType := resolveMimeType(filename, providedMime, data)

	item := AttachmentItem{
		Name:      filename,
		Mime:      mimeType,
		SizeBytes: int64(len(data)),
	}

	switch {
	case strings.HasPrefix(strings.ToLower(mimeType), "image/"):
		item.Kind = agent2.AttachmentKindImage
		item.URL = "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(data)
	case ext == ".pdf" || strings.EqualFold(mimeType, "application/pdf"):
		item.Kind = agent2.AttachmentKindDocument
		item.Mime = "application/pdf"
		if extracted := ExtractPDFText(data); extracted != "" {
			item.Text = extracted
		} else {
			item.Text = "[PDF 文件未提取到可选中文本，可能为扫描件或加密文档]"
		}
	case IsUploadedTextDoc(ext, mimeType):
		item.Kind = agent2.AttachmentKindText
		text := strings.ReplaceAll(string(data), "\r\n", "\n")
		if !utf8.ValidString(text) {
			text = strings.ToValidUTF8(text, "")
		}
		const maxTextRunes = 60000
		if runes := []rune(text); len(runes) > maxTextRunes {
			text = string(runes[:maxTextRunes]) + "\n... [文档内容过长已截断]"
		}
		item.Text = text
	default:
		item.Kind = agent2.AttachmentKindBinary
		item.URL = "data:" + mimeType + ";base64," + base64.StdEncoding.EncodeToString(data)
	}
	return item
}

// ExtractKnowledgeText 提取知识库文档的纯文本内容（PDF/Markdown/TXT 等）。
func ExtractKnowledgeText(filename, providedMime string, data []byte) (extracted string, resolvedMime string, skipReason string) {
	ext, mimeType := resolveMimeType(filename, providedMime, data)
	switch {
	case ext == ".pdf" || strings.Contains(strings.ToLower(mimeType), "pdf"):
		extracted = ExtractPDFText(data)
		if extracted == "" {
			return "", "application/pdf", fmt.Sprintf("%s（未提取到 PDF 文本，可能为扫描图片版）", filename)
		}
		return extracted, "application/pdf", ""
	case IsUploadedTextDoc(ext, mimeType):
		if utf8.Valid(data) {
			extracted = string(data)
		} else {
			extracted = strings.ToValidUTF8(string(data), "")
		}
		return extracted, mimeType, ""
	default:
		return "", mimeType, fmt.Sprintf("%s（仅支持 PDF / Markdown / TXT 等文本文档）", filename)
	}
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
