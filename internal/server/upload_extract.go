package server

import "github.com/flint-way/web/internal/extract"

func isUploadedTextDoc(ext, mimeType string) bool {
	return extract.IsUploadedTextDoc(ext, mimeType)
}

// extractPDFText 使用纯 Go 轻量解析 PDF 文本流（支持明文流与 FlateDecode/zlib 压缩流）。
func extractPDFText(data []byte) string {
	return extract.ExtractPDFText(data)
}
