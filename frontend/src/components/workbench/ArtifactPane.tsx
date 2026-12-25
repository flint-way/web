import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  FileText,
  GitBranch,
  Globe,
  Maximize2,
  Minimize2,
  Sparkles,
  Table2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  copyTextToClipboard,
  downloadTextFile,
  extractArtifactsFromContent,
  parseMarkdownTableToCSV,
  sanitizeFilename,
  type ArtifactKind,
  type ExtractedArtifact,
} from '@flint-way/utils';
import { useFlintway } from '@/store/useFlintwayStore';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import { cn } from '@/lib/utils';

type FilterGroup = 'all' | 'web' | 'diagram' | 'table' | 'code';

const FILTER_OPTIONS: Array<{ id: FilterGroup; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'web', label: '网页' },
  { id: 'diagram', label: '图表' },
  { id: 'table', label: '表格' },
  { id: 'code', label: '代码' },
];

function matchFilter(kind: ArtifactKind, group: FilterGroup): boolean {
  if (group === 'all') return true;
  if (group === 'web') return kind === 'html' || kind === 'svg';
  if (group === 'diagram') return kind === 'mermaid';
  if (group === 'table') return kind === 'table';
  return kind === 'code' || kind === 'markdown';
}

function buildMermaidSrcDoc(code: string, dark: boolean): string {
  const safeCode = JSON.stringify(code);
  const bg = dark ? '#111110' : '#faf9f6';
  const fg = dark ? '#f6f5f0' : '#1c1917';
  const theme = dark ? 'dark' : 'default';
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body { margin: 0; padding: 16px; background: ${bg}; color: ${fg}; font-family: system-ui, sans-serif; display: flex; align-items: center; justify-content: center; min-height: calc(100vh - 32px); }
  #err { font-size: 12px; color: #ef4444; white-space: pre-wrap; max-width: 100%; }
  svg { max-width: 100%; height: auto; }
</style>
</head>
<body>
  <div id="graph"></div>
  <div id="err"></div>
  <script type="module">
    const code = ${safeCode};
    try {
      const mermaid = (await import('https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs')).default;
      mermaid.initialize({ startOnLoad: false, theme: '${theme}', securityLevel: 'strict' });
      const { svg } = await mermaid.render('mmd-svg', code);
      document.getElementById('graph').innerHTML = svg;
    } catch (e) {
      document.getElementById('err').textContent = 'Mermaid 渲染失败（可能处于离线环境或语法有误），可切换「源码」查看：\\n' + (e?.message || e);
    }
  </script>
</body>
</html>`;
}

export function ArtifactPane() {
  const { entries, theme, requestedArtifactMatch } = useFlintway();

  const artifacts = useMemo(() => {
    const list: ExtractedArtifact[] = [];
    for (const entry of entries) {
      if (entry.kind !== 'assistant' || !entry.data.content) continue;
      list.push(...extractArtifactsFromContent(entry.data.id, entry.data.content));
    }
    return list;
  }, [entries]);

  const [filter, setFilter] = useState<FilterGroup>('all');
  const [selectedId, setSelectedId] = useState<string>('');
  const [viewMode, setViewMode] = useState<'preview' | 'code'>('preview');
  const [fullscreen, setFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);

  const filteredArtifacts = useMemo(
    () => artifacts.filter((a) => matchFilter(a.kind, filter)),
    [artifacts, filter]
  );

  // 统计各分组数量
  const groupCounts = useMemo(() => {
    const counts: Record<FilterGroup, number> = { all: artifacts.length, web: 0, diagram: 0, table: 0, code: 0 };
    for (const a of artifacts) {
      if (matchFilter(a.kind, 'web')) counts.web += 1;
      else if (matchFilter(a.kind, 'diagram')) counts.diagram += 1;
      else if (matchFilter(a.kind, 'table')) counts.table += 1;
      else counts.code += 1;
    }
    return counts;
  }, [artifacts]);

  useEffect(() => {
    if (filteredArtifacts.length === 0) {
      if (filter !== 'all' && artifacts.length > 0) {
        setFilter('all');
      } else {
        setSelectedId('');
      }
      return;
    }
    if (!filteredArtifacts.some((a) => a.id === selectedId)) {
      const latest = filteredArtifacts[filteredArtifacts.length - 1];
      setSelectedId(latest.id);
      setViewMode(latest.previewable ? 'preview' : 'code');
    }
  }, [filteredArtifacts, artifacts.length, filter, selectedId]);

  // 响应聊天区代码块顶栏「预览」点击，精准定位对应 Artifact 并切换为预览态
  useEffect(() => {
    if (!requestedArtifactMatch || artifacts.length === 0) return;
    const needle = requestedArtifactMatch.content.trim();
    const matched =
      [...artifacts].reverse().find((a) => a.content.trim() === needle) ||
      [...artifacts].reverse().find((a) => a.previewable);
    if (matched) {
      if (filter !== 'all' && !matchFilter(matched.kind, filter)) {
        setFilter('all');
      }
      setSelectedId(matched.id);
      setViewMode(matched.previewable ? 'preview' : 'code');
    }
  }, [requestedArtifactMatch, artifacts, filter]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fullscreen]);

  const current =
    filteredArtifacts.find((a) => a.id === selectedId) ||
    filteredArtifacts[filteredArtifacts.length - 1];

  if (!current) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2.5 py-12 text-center">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
          <Sparkles className="h-5 w-5" />
        </div>
        <div className="text-xs font-medium text-[var(--text-primary)]">暂无 Artifact 预览内容</div>
        <div className="max-w-[250px] text-[11px] leading-relaxed text-[var(--text-muted)]">
          回复中的 HTML / SVG 网页、Mermaid 图表、结构化表格与代码块将自动汇总于此。
        </div>
      </div>
    );
  }

  const handleSelect = (art: ExtractedArtifact) => {
    setSelectedId(art.id);
    setViewMode(art.previewable ? 'preview' : 'code');
  };

  const handleCopy = async () => {
    const text = current.kind === 'table' ? parseMarkdownTableToCSV(current.content) : current.content;
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      toast.success(current.kind === 'table' ? '已复制表格 CSV' : '已复制 Artifact 内容');
    } else {
      toast.error('复制失败，请检查浏览器剪贴板权限');
    }
  };

  const handleDownload = () => {
    const extMap: Record<ArtifactKind, string> = {
      table: 'csv',
      mermaid: 'mmd',
      markdown: 'md',
      html: 'html',
      svg: 'svg',
      code: current.lang || 'txt',
    };
    const ext = extMap[current.kind];
    const payload = current.kind === 'table' ? parseMarkdownTableToCSV(current.content) : current.content;
    const baseName = sanitizeFilename(current.title.split('·')[0] || 'artifact', 'artifact');
    downloadTextFile(payload, `${baseName}.${ext}`, 'text/plain;charset=utf-8');
    toast.success(`已下载 ${baseName}.${ext}`);
  };

  const renderKindIcon = (kind: ArtifactKind) => {
    switch (kind) {
      case 'html':
      case 'svg':
        return <Globe className="h-3.5 w-3.5 text-[var(--accent)]" />;
      case 'table':
        return <Table2 className="h-3.5 w-3.5 text-[var(--accent)]" />;
      case 'mermaid':
        return <GitBranch className="h-3.5 w-3.5 text-[var(--accent)]" />;
      case 'markdown':
        return <FileText className="h-3.5 w-3.5 text-[var(--accent)]" />;
      default:
        return <Code2 className="h-3.5 w-3.5 text-[var(--accent)]" />;
    }
  };

  const htmlSrcDoc =
    current.kind === 'svg'
      ? `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:${theme === 'dark' ? '#111110' : '#faf9f6'};">${current.content}</body></html>`
      : current.kind === 'mermaid'
      ? buildMermaidSrcDoc(current.content, theme === 'dark')
      : current.content;

  const renderBody = (isFull: boolean) => (
    <div
      className={cn(
        'flex-1 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)]',
        isFull ? 'min-h-0' : 'min-h-[320px]'
      )}
    >
      {viewMode === 'preview' && current.previewable ? (
        current.kind === 'markdown' || current.kind === 'table' ? (
          <div className="p-4 text-sm">
            <MarkdownRenderer content={current.content} />
          </div>
        ) : (
          <iframe
            title={current.title}
            // 严格仅允许 allow-scripts，不包含 allow-same-origin，隔离主站 Cookie 与 API 权限
            sandbox="allow-scripts"
            srcDoc={htmlSrcDoc}
            className={cn(
              'h-full w-full border-0',
              current.kind === 'html' ? 'bg-white' : 'bg-[var(--bg-base)]',
              isFull ? 'min-h-[75vh]' : 'min-h-[420px]'
            )}
          />
        )
      ) : (
        <div className="p-3 text-xs">
          <MarkdownRenderer
            disableCollapse
            content={`\`\`\`${current.lang || 'text'}\n${current.content}\n\`\`\``}
          />
        </div>
      )}
    </div>
  );

  const toolbar = (isFull: boolean) => (
    <div className="flex flex-col gap-2">
      {/* 分类筛选条 */}
      <div className="flex flex-wrap items-center gap-1">
        {FILTER_OPTIONS.map((opt) => {
          const count = groupCounts[opt.id];
          const active = filter === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              disabled={opt.id !== 'all' && count === 0}
              onClick={() => setFilter(opt.id)}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed',
                active
                  ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-hover)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              )}
            >
              <span>{opt.label}</span>
              <span className="text-[10px] opacity-75">{count}</span>
            </button>
          );
        })}
      </div>

      {/* 下拉选择 + 操作按钮 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {renderKindIcon(current.kind)}
          <select
            value={current.id}
            onChange={(e) => {
              const found = filteredArtifacts.find((a) => a.id === e.target.value);
              if (found) handleSelect(found);
            }}
            className="min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-1 text-[11px] text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent)]"
          >
            {[...filteredArtifacts].reverse().map((art) => (
              <option key={art.id} value={art.id}>
                {art.title}
              </option>
            ))}
          </select>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {current.previewable && (
            <div className="flex rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('preview')}
                className={cn(
                  'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] cursor-pointer',
                  viewMode === 'preview'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)] font-medium'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                )}
              >
                <Eye className="h-3 w-3" />
                <span>预览</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('code')}
                className={cn(
                  'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] cursor-pointer',
                  viewMode === 'code'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)] font-medium'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                )}
              >
                <Code2 className="h-3 w-3" />
                <span>源码</span>
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleCopy()}
            title={current.kind === 'table' ? '复制表格 CSV' : '复制内容'}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-[var(--success)]" /> : <Copy className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={handleDownload}
            title={current.kind === 'table' ? '导出 CSV 文件' : '下载文件'}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setFullscreen((v) => !v)}
            title={isFull ? '退出全屏 (Esc)' : '全屏预览'}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            {isFull ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <div className="flex h-full flex-col gap-2.5">
        {toolbar(false)}
        {renderBody(false)}
      </div>

      {fullscreen && (
        <div className="fw-overlay-anim fixed inset-0 z-50 flex flex-col gap-3 bg-[var(--bg-base)]/95 p-4 backdrop-blur-sm">
          {toolbar(true)}
          {renderBody(true)}
        </div>
      )}
    </>
  );
}
