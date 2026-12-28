import { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  FileCode2,
  FileText,
  Loader2,
} from 'lucide-react';
import {
  IconArtifact,
  IconExport,
  IconKnowledge,
  IconMoon,
  IconNewChat,
  IconSidebarToggle,
  IconSun,
} from '@/assets/icons';
import { toast } from 'sonner';
import {
  buildSessionMarkdown,
  buildStandaloneShareHTML,
  copyTextToClipboard,
  downloadTextFile,
  extractArtifactsFromContent,
  sanitizeFilename,
} from '@flint-way/utils';
import { api } from '@/lib/api';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { FlintLogo } from '@/components/FlintLogo';
import { useChatStore, useUIStore, useWorkbenchStore } from '@/store/useFlintwayStore';
import { cn } from '@/lib/utils';

export function Titlebar() {
  const {
    theme,
    toggleTheme,
    leftCollapsed,
    setLeftCollapsed,
    setActiveView,
    rightOpen,
    setRightOpen,
    workbenchTab,
    setWorkbenchTab,
  } = useUIStore();
  const {
    currentSessionId,
    currentSessionTitle,
    currentModel,
    createSession,
    switchSession,
    renameSession,
  } = useWorkbenchStore();
  const { entries, streamingSessionIds } = useChatStore();
  const bgStreamingIds = useMemo(
    () => streamingSessionIds.filter((id) => id && id !== '__default__' && id !== currentSessionId),
    [streamingSessionIds, currentSessionId]
  );

  const [exportOpen, setExportOpen] = useState(false);
  const [includeReasoning, setIncludeReasoning] = useState(true);
  const [includeImages, setIncludeImages] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [creating, setCreating] = useState(false);

  const hasMessages = useMemo(
    () => entries.some((e) => e.kind === 'user' || e.kind === 'assistant'),
    [entries]
  );
  const hasArtifacts = useMemo(
    () =>
      entries.some(
        (e) =>
          e.kind === 'assistant' &&
          Boolean(e.data.content) &&
          extractArtifactsFromContent(e.data.id, e.data.content).length > 0
      ),
    [entries]
  );

  const toggleRightTab = (tab: 'artifact' | 'knowledge') => {
    if (rightOpen && workbenchTab === tab) {
      setRightOpen(false);
    } else {
      setWorkbenchTab(tab);
      setRightOpen(true);
    }
  };

  const handleQuickNewSession = async () => {
    if (creating) return;
    setCreating(true);
    try {
      setActiveView('chat');
      await createSession('');
    } finally {
      setCreating(false);
    }
  };

  const commitTitleRename = async () => {
    setRenaming(false);
    const val = titleDraft.trim();
    if (currentSessionId && val && val !== currentSessionTitle) {
      await renameSession(currentSessionId, val);
    }
  };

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
    <header className="titlebar flex h-12 sm:h-11 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-base)]/90 backdrop-blur-md px-2.5 sm:px-3.5 select-none">
      <div className="flex min-w-0 items-center gap-1 sm:gap-2">
        <button
          type="button"
          onClick={() => setLeftCollapsed((v) => !v)}
          title="切换会话侧栏 (Ctrl+B)"
          className={cn(
            'group inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-xl text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer',
            !leftCollapsed && 'text-[var(--text-primary)]'
          )}
        >
          <IconSidebarToggle className="fw-icon-pop h-4 w-4" />
        </button>

        {leftCollapsed && (
          <button
            type="button"
            disabled={creating}
            onClick={() => void handleQuickNewSession()}
            title="新建空白对话"
            className="group inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-xl text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)] disabled:opacity-50 cursor-pointer"
          >
            <IconNewChat className="fw-icon-pop h-4 w-4" />
          </button>
        )}

        <button
          type="button"
          onClick={() => setActiveView('chat')}
          title="Flintway · 悬停触发线性动效，点击擦出火花并返回对话"
          className="fw-logo-trigger group flex items-center gap-1.5 shrink-0 px-1 py-1 text-[var(--text-primary)] transition-opacity hover:opacity-90 cursor-pointer"
        >
          <FlintLogo className="h-5 w-5" animated interactive />
          <span className="hidden min-[390px]:inline text-[13px] font-semibold tracking-wide text-[var(--text-primary)]">
            Flintway
          </span>
        </button>

        <span className="hidden sm:inline text-[var(--border-strong)]">/</span>
        {renaming ? (
          <input
            autoFocus
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={() => void commitTitleRename()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitTitleRename();
              if (e.key === 'Escape') setRenaming(false);
            }}
            className="hidden sm:inline-block w-52 rounded border border-[var(--accent)] bg-[var(--bg-base)] px-2 py-0.5 text-xs text-[var(--text-primary)] outline-none"
          />
        ) : (
          <button
            type="button"
            disabled={!currentSessionId}
            onClick={() => {
              if (!currentSessionId) return;
              setTitleDraft(currentSessionTitle || '');
              setRenaming(true);
            }}
            title={currentSessionId ? '点击重命名当前对话' : '新对话'}
            className="hidden sm:inline-block max-w-[260px] truncate rounded px-1.5 py-0.5 text-left text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:hover:bg-transparent cursor-pointer"
          >
            {currentSessionTitle || '新对话'}
          </button>
        )}
        {bgStreamingIds.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setActiveView('chat');
              void switchSession(bgStreamingIds[0]);
            }}
            title="点击切回正在后台生成的对话"
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent)] transition-opacity hover:opacity-85 cursor-pointer"
          >
            <Loader2 className="h-3 w-3 animate-spin" />
            <span>{bgStreamingIds.length} 个后台对话进行中</span>
          </button>
        )}
      </div>

      <div className="flex items-center gap-1 sm:gap-1.5">
        {hasMessages && (
          <Popover open={exportOpen} onOpenChange={setExportOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                title="导出独立 HTML 分享页或 Markdown"
                className="group inline-flex h-9 w-9 sm:h-8 sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <IconExport className="fw-icon-pop h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--accent)]" />
                <span className="hidden md:inline">导出</span>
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
                    <Check className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{copiedMd ? '已复制 Markdown' : '复制 Markdown'}</span>
                </button>
              </div>
            </PopoverContent>
          </Popover>
        )}

        <button
          type="button"
          onClick={() => toggleRightTab('knowledge')}
          title="打开或收起右侧全局知识库"
          className={cn(
            'group inline-flex h-9 w-9 sm:h-8 sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:px-2.5 text-xs font-medium transition-colors cursor-pointer',
            rightOpen && workbenchTab === 'knowledge'
              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          )}
        >
          <IconKnowledge className="fw-icon-pop h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--accent)]" />
          <span className="hidden sm:inline">知识库</span>
        </button>

        <button
          type="button"
          onClick={() => toggleRightTab('artifact')}
          title="打开或收起右侧 Artifact 预览"
          className={cn(
            'group relative inline-flex h-9 w-9 sm:h-8 sm:w-auto items-center justify-center gap-1.5 rounded-xl sm:px-2.5 text-xs font-medium transition-colors cursor-pointer',
            rightOpen && workbenchTab !== 'knowledge'
              ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          )}
        >
          <IconArtifact className="fw-icon-pop h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--accent)]" />
          <span className="hidden sm:inline">Artifact</span>
          {hasArtifacts && !(rightOpen && workbenchTab !== 'knowledge') && (
            <span className="absolute right-1.5 top-1.5 sm:static h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
          )}
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          title={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          className="group inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-xl text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          {theme === 'dark' ? (
            <IconSun className="fw-icon-pop h-4 w-4 text-amber-400" />
          ) : (
            <IconMoon className="fw-icon-pop h-4 w-4 text-indigo-500/85" />
          )}
        </button>
      </div>
    </header>
  );
}
