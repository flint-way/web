import { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileCode2,
  FileText,
  Moon,
  PanelLeft,
  PanelRight,
  Sun,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  buildSessionMarkdown,
  buildStandaloneShareHTML,
  copyTextToClipboard,
  downloadTextFile,
  sanitizeFilename,
} from '@flint-way/utils';
import { api } from '@/lib/api';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useUIStore, useWorkbenchStore } from '@/store/useFlintwayStore';
import { cn } from '@/lib/utils';

export function Titlebar() {
  const { theme, toggleTheme, leftCollapsed, setLeftCollapsed, rightOpen, setRightOpen } = useUIStore();
  const { currentSessionId, currentSessionTitle, currentModel } = useWorkbenchStore();

  const [exportOpen, setExportOpen] = useState(false);
  const [includeReasoning, setIncludeReasoning] = useState(true);
  const [includeImages, setIncludeImages] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);

  const loadCurrentMessages = async () => {
    if (!currentSessionId) {
      toast.info('当前没有可导出的会话');
      return null;
    }
    const res = await api.getSessionMessages(currentSessionId);
    const msgs = res.messages || [];
    if (msgs.length === 0) {
      toast.info('当前会话暂无消息可导出');
      return null;
    }
    return msgs;
  };

  const handleExportHTML = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const msgs = await loadCurrentMessages();
      if (!msgs) return;
      const title = currentSessionTitle || 'Flintway 会话分享';
      const html = buildStandaloneShareHTML(title, msgs, {
        includeReasoning,
        includeImages,
        model: currentModel,
      });
      downloadTextFile(html, `${sanitizeFilename(title, 'flintway-share')}.html`, 'text/html;charset=utf-8');
      toast.success('已导出独立 HTML 分享页（发给他人双击即可查看）');
      setExportOpen(false);
    } catch (e) {
      toast.error('导出 HTML 失败：' + (e as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const handleExportMarkdown = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const msgs = await loadCurrentMessages();
      if (!msgs) return;
      const title = currentSessionTitle || 'Flintway 会话记录';
      const md = buildSessionMarkdown(title, msgs, {
        includeReasoning,
        includeImages,
        model: currentModel,
      });
      downloadTextFile(md, `${sanitizeFilename(title, 'flintway-session')}.md`, 'text/markdown;charset=utf-8');
      toast.success('已导出当前会话为 Markdown');
      setExportOpen(false);
    } catch (e) {
      toast.error('导出 Markdown 失败：' + (e as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const handleCopyMarkdown = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const msgs = await loadCurrentMessages();
      if (!msgs) return;
      const title = currentSessionTitle || 'Flintway 会话记录';
      const md = buildSessionMarkdown(title, msgs, {
        includeReasoning,
        includeImages,
        model: currentModel,
      });
      const ok = await copyTextToClipboard(md);
      if (ok) {
        setCopiedMd(true);
        setTimeout(() => setCopiedMd(false), 1800);
        toast.success('已复制会话 Markdown 到剪贴板');
      } else {
        toast.error('复制失败，请检查浏览器剪贴板权限');
      }
    } catch (e) {
      toast.error('复制失败：' + (e as Error).message);
    } finally {
      setExporting(false);
    }
  };

  return (
    <header className="titlebar flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 sm:px-3 select-none">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={() => setLeftCollapsed((v) => !v)}
          title="切换会话侧栏 (Ctrl+B)"
          className={cn(
            'inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer',
            !leftCollapsed && 'text-[var(--text-primary)]'
          )}
        >
          <PanelLeft className="h-4 w-4" />
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          <img
            src="/brand.svg"
            alt="Flintway"
            className="h-4 w-4 rounded-sm object-contain"
          />
          <span className="text-xs font-semibold tracking-wider text-[var(--text-primary)]">
            Flintway
          </span>
        </div>

        <span className="hidden sm:inline text-[var(--border-strong)]">/</span>
        <span
          className="hidden sm:inline max-w-[260px] truncate text-xs font-medium text-[var(--text-secondary)]"
          title={currentSessionTitle}
        >
          {currentSessionTitle}
        </span>
      </div>

      <div className="flex items-center gap-1.5">
        <Popover open={exportOpen} onOpenChange={setExportOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              title="导出独立 HTML 分享页或 Markdown"
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden md:inline">导出 / 分享</span>
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-64 p-2.5">
            <div className="mb-2 text-[11px] font-semibold text-[var(--text-primary)]">
              纯前端导出与离线分享
            </div>

            <div className="mb-2.5 space-y-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-2 text-[11px] text-[var(--text-secondary)]">
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span>保留思考过程</span>
                <input
                  type="checkbox"
                  checked={includeReasoning}
                  onChange={(e) => setIncludeReasoning(e.target.checked)}
                  className="accent-[var(--accent)] cursor-pointer"
                />
              </label>
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span>保留上传图片</span>
                <input
                  type="checkbox"
                  checked={includeImages}
                  onChange={(e) => setIncludeImages(e.target.checked)}
                  className="accent-[var(--accent)] cursor-pointer"
                />
              </label>
            </div>

            <div className="space-y-1">
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleExportHTML()}
                className="flex w-full items-center gap-2 rounded-md bg-[var(--accent)] px-2.5 py-1.5 text-left text-xs font-medium text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
              >
                <FileCode2 className="h-3.5 w-3.5 shrink-0" />
                <span>导出独立 HTML 分享页</span>
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleExportMarkdown()}
                className="flex w-full items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-left text-xs text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
              >
                <FileText className="h-3.5 w-3.5 shrink-0" />
                <span>导出 Markdown (.md)</span>
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleCopyMarkdown()}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
              >
                {copiedMd ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>{copiedMd ? '已复制 Markdown' : '复制 Markdown'}</span>
              </button>
            </div>
          </PopoverContent>
        </Popover>

        <button
          type="button"
          onClick={() => setRightOpen((v) => !v)}
          title="切换右侧面板（Artifact / 知识库）"
          className={cn(
            'inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors cursor-pointer',
            rightOpen
              ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent-hover)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          )}
        >
          <PanelRight className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">工作台</span>
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          className="inline-flex h-7 w-7 sm:w-auto items-center justify-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] sm:px-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] cursor-pointer"
        >
          {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          <span className="hidden lg:inline">{theme === 'dark' ? '浅色' : '深色'}</span>
        </button>
      </div>
    </header>
  );
}
