import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  Eye,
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
import { PreviewKindIcon, SandboxedPreviewFrame } from '@/components/PreviewCard';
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

export function ArtifactPane() {
  const { entries, requestedArtifactMatch } = useFlintway();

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
  // 每个 artifact 记住自己的预览/源码选择，切换回来不丢失（与内嵌卡片体验对齐）
  const [viewModeById, setViewModeById] = useState<Record<string, 'preview' | 'code'>>({});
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
      setSelectedId(filteredArtifacts[filteredArtifacts.length - 1].id);
    }
  }, [filteredArtifacts, artifacts.length, filter, selectedId]);

  // 响应聊天区代码块顶栏「预览」点击，精准定位对应 Artifact 并切换为预览态
  useEffect(() => {
    if (!requestedArtifactMatch || artifacts.length === 0) return;
    const needle = requestedArtifactMatch.content.trim();
    // 精确匹配优先；流式生成中代码块仍在增长时允许包含关系匹配。
    // 不再回退到「任意最新可预览 artifact」——点 A 却打开 B 比不跳更误导
    // （如用户消息里的代码块并不在 artifact 列表中）。
    const matched =
      [...artifacts].reverse().find((a) => a.content.trim() === needle) ||
      [...artifacts]
        .reverse()
        .find((a) => a.content.trim().includes(needle) || needle.includes(a.content.trim()));
    if (matched) {
      if (filter !== 'all' && !matchFilter(matched.kind, filter)) {
        setFilter('all');
      }
      setSelectedId(matched.id);
      setViewModeById((prev) => ({
        ...prev,
        [matched.id]: matched.previewable ? 'preview' : 'code',
      }));
    }
  }, [requestedArtifactMatch, artifacts, filter]);

  useEffect(() => {
    setCopied(false);
  }, [selectedId]);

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

  const viewMode: 'preview' | 'code' =
    viewModeById[current.id] ?? (current.previewable ? 'preview' : 'code');
  const setViewMode = (mode: 'preview' | 'code') =>
    setViewModeById((prev) => ({ ...prev, [current.id]: mode }));

  const handleSelect = (art: ExtractedArtifact) => {
    setSelectedId(art.id);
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
    if (kind === 'table') return <Table2 className="h-3.5 w-3.5 text-[var(--accent)]" />;
    if (kind === 'code') return <Code2 className="h-3.5 w-3.5 text-[var(--accent)]" />;
    // html/svg/mermaid/markdown 与对话流内嵌卡片共用同一套类型图标
    return (
      <span className="text-[var(--accent)]">
        <PreviewKindIcon kind={kind} />
      </span>
    );
  };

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
            <MarkdownRenderer content={current.content} disablePreviewCards />
          </div>
        ) : (
          <SandboxedPreviewFrame
            // key 保证切换 artifact 时文档完全重载，不残留上一个预览的脚本状态
            key={current.id}
            kind={current.kind as 'html' | 'svg' | 'mermaid'}
            code={current.content}
            title={current.title}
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
            disablePreviewCards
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
          <div className="flex rounded-md border border-[var(--border-subtle)] bg-[var(--bg-base)] p-0.5">
            <button
              type="button"
              aria-pressed={viewMode === 'preview'}
              disabled={!current.previewable}
              title={current.previewable ? '预览' : '该类型不支持预览，仅可查看源码'}
              onClick={() => setViewMode('preview')}
              className={cn(
                'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]',
                current.previewable ? 'cursor-pointer' : 'cursor-not-allowed opacity-40',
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
              aria-pressed={viewMode === 'code'}
              title="源码"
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
