import { useMemo, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Download,
  Edit2,
  FileCode2,
  Loader2,
  MoreHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  IconCommand,
  IconModels,
  IconNewChat,
  IconPrompt,
  IconSearch,
  IconSettings,
} from '@/assets/icons';
import { toast } from 'sonner';
import {
  buildSessionMarkdown,
  buildStandaloneShareHTML,
  downloadTextFile,
  sanitizeFilename,
} from '@flint-way/utils';
import { api } from '@/lib/api';
import { useChatStore, useUIStore, useWorkbenchStore } from '@/store/useFlintwayStore';
import { cn } from '@/lib/utils';
import type { SessionItem } from '@/lib/types';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

type SessionTimeBucket = '今天' | '近 7 天' | '更早';

function classifySessionBucket(updatedAt?: string): SessionTimeBucket {
  if (!updatedAt) return '更早';
  const ts = Date.parse(updatedAt);
  if (Number.isNaN(ts)) return '更早';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ts >= startOfToday) return '今天';
  const sevenDaysAgo = startOfToday - 6 * 24 * 60 * 60 * 1000;
  if (ts >= sevenDaysAgo) return '近 7 天';
  return '更早';
}

export function LeftSidebar() {
  const {
    leftCollapsed,
    setLeftCollapsed,
    activeView,
    setActiveView,
    setCmdPaletteOpen,
    setDeleteSessionTarget,
  } = useUIStore();
  const {
    sessions,
    currentSessionId,
    createSession,
    switchSession,
    renameSession,
    archiveSession,
  } = useWorkbenchStore();
  const { streamingSessionIds } = useChatStore();

  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');

  const normalizedQuery = query.trim().toLowerCase();

  const activeSessions = useMemo(
    () =>
      sessions.filter(
        (s) =>
          !s.archived &&
          (!normalizedQuery ||
            (s.title || s.id).toLowerCase().includes(normalizedQuery))
      ),
    [sessions, normalizedQuery]
  );

  const archivedSessions = useMemo(
    () =>
      sessions.filter(
        (s) =>
          s.archived &&
          (!normalizedQuery ||
            (s.title || s.id).toLowerCase().includes(normalizedQuery))
      ),
    [sessions, normalizedQuery]
  );

  const groupedActive = useMemo(() => {
    const order: SessionTimeBucket[] = ['今天', '近 7 天', '更早'];
    const buckets: Record<SessionTimeBucket, SessionItem[]> = {
      今天: [],
      '近 7 天': [],
      更早: [],
    };
    for (const s of activeSessions) {
      buckets[classifySessionBucket(s.updated_at)].push(s);
    }
    return order
      .map((label) => ({ label, items: buckets[label] }))
      .filter((g) => g.items.length > 0);
  }, [activeSessions]);

  if (leftCollapsed) return null;

  const closeOnMobile = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setLeftCollapsed(true);
    }
  };

  const handleInstantNewSession = async () => {
    if (creating) return;
    setCreating(true);
    try {
      setActiveView('chat');
      await createSession('');
      closeOnMobile();
    } finally {
      setCreating(false);
    }
  };

  const handleNavView = (target: 'knowledge' | 'models' | 'settings') => {
    setActiveView(activeView === target ? 'chat' : target);
    closeOnMobile();
  };

  const submitRename = async (s: SessionItem) => {
    const val = renameText.trim();
    setRenamingId(null);
    if (val && val !== s.title) {
      await renameSession(s.id, val);
    }
  };

  const handleExportSession = async (s: SessionItem) => {
    try {
      const res = await api.getSessionMessages(s.id);
      const title = s.title || s.id;
      const md = buildSessionMarkdown(title, res.messages || []);
      downloadTextFile(md, `${sanitizeFilename(title, 'flintway-session')}.md`, 'text/markdown;charset=utf-8');
      toast.success('已导出为 Markdown');
    } catch (e) {
      toast.error('导出失败：' + (e as Error).message);
    }
  };

  const handleExportSessionHTML = async (s: SessionItem) => {
    try {
      const res = await api.getSessionMessages(s.id);
      const title = s.title || s.id;
      const html = buildStandaloneShareHTML(title, res.messages || []);
      downloadTextFile(html, `${sanitizeFilename(title, 'flintway-share')}.html`, 'text/html;charset=utf-8');
      toast.success('已导出独立 HTML 分享页');
    } catch (e) {
      toast.error('导出 HTML 失败：' + (e as Error).message);
    }
  };

  return (
    <>
      {/* Mobile Backdrop */}
      <div
        onClick={() => setLeftCollapsed(true)}
        className="fw-overlay-anim fixed inset-0 z-30 bg-black/50 backdrop-blur-[1px] md:hidden"
      />

      <aside className="fw-slide-left fixed inset-y-0 left-0 z-40 flex h-full w-64 shrink-0 flex-col overflow-hidden border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] shadow-xl md:static md:z-auto md:shadow-none">
        {/* Compact New Chat & Search */}
        <div className="px-3 pt-3.5 pb-2.5 space-y-2.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={creating}
              onClick={() => void handleInstantNewSession()}
              title="一键新建空白对话（首条消息自动起标题）"
              className="group fw-card-lift flex flex-1 items-center justify-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-[13px] font-medium text-[var(--text-primary)] shadow-xs hover:border-[var(--accent)]/50 hover:bg-[var(--bg-elevated)] disabled:opacity-50 cursor-pointer"
            >
              <IconNewChat className="fw-icon-pop h-4 w-4 text-[var(--accent)]" />
              <span>开启新对话</span>
            </button>
            <button
              type="button"
              onClick={() => setLeftCollapsed(true)}
              title="关闭侧栏"
              className="rounded-xl p-2 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] md:hidden cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="relative">
            <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索对话…"
              className="w-full rounded-lg border border-transparent bg-[var(--bg-hover)] py-[7px] pl-8.5 pr-7 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-all focus-visible:border-[var(--accent)]/40 focus-visible:bg-[var(--bg-surface)] focus-visible:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {/* Sessions List (Grouped by Time) */}
        <div className="flex-1 overflow-y-auto px-2 py-1 space-y-3">
          {groupedActive.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-[var(--text-muted)]">
              {normalizedQuery ? '未找到匹配的对话' : '暂无历史对话'}
            </div>
          ) : (
            groupedActive.map((group) => (
              <div key={group.label} className="space-y-0.5">
                <div className="px-2.5 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                  {group.label}
                </div>
                {group.items.map((s) => {
                  const active = activeView === 'chat' && s.id === currentSessionId;
                  const isStreamingThis = streamingSessionIds.includes(s.id);
                  const isRenaming = renamingId === s.id;
                  return (
                    <div
                      key={s.id}
                      onClick={() => {
                        if (!isRenaming) {
                          setActiveView('chat');
                          void switchSession(s.id);
                          closeOnMobile();
                        }
                      }}
                      className={cn(
                        'group flex items-center justify-between gap-2 rounded-lg px-2.5 py-[7px] text-[13px] transition-colors cursor-pointer',
                        active
                          ? 'bg-[var(--bg-active)] text-[var(--text-primary)] font-medium shadow-[inset_2px_0_0_var(--accent)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      {isRenaming ? (
                        <input
                          autoFocus
                          value={renameText}
                          onChange={(e) => setRenameText(e.target.value)}
                          onBlur={() => void submitRename(s)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void submitRename(s);
                            if (e.key === 'Escape') setRenamingId(null);
                          }}
                          onClick={(e) => e.stopPropagation()}
                          className="w-full rounded border border-[var(--accent)] bg-[var(--bg-base)] px-1.5 py-0.5 text-xs text-[var(--text-primary)] outline-none"
                        />
                      ) : (
                        <>
                          <span className="flex min-w-0 flex-1 items-center gap-2">
                            {isStreamingThis && (
                              <Loader2
                                className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]"
                                aria-label="正在生成"
                              />
                            )}
                            <span className="truncate">{s.title || s.id}</span>
                          </span>
                          {isStreamingThis && (
                            <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                              生成中
                            </span>
                          )}
                          <div
                            className="flex items-center opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <button
                                  type="button"
                                  className="rounded p-0.5 hover:bg-[var(--bg-muted)] cursor-pointer"
                                >
                                  <MoreHorizontal className="h-3.5 w-3.5" />
                                </button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent>
                                <DropdownMenuItem
                                  onClick={() => {
                                    setRenamingId(s.id);
                                    setRenameText(s.title || '');
                                  }}
                                >
                                  <Edit2 className="h-3.5 w-3.5" /> 重命名
                                </DropdownMenuItem>
                                <DropdownMenuItem onClick={() => void handleExportSessionHTML(s)}>
                                  <FileCode2 className="h-3.5 w-3.5" /> 导出独立 HTML 分享页
                                </DropdownMenuItem>
                                <DropdownMenuItem onClick={() => void handleExportSession(s)}>
                                  <Download className="h-3.5 w-3.5" /> 导出 Markdown
                                </DropdownMenuItem>
                                <DropdownMenuItem onClick={() => void archiveSession(s.id, true)}>
                                  <Archive className="h-3.5 w-3.5" /> 归档
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  danger
                                  onClick={() => setDeleteSessionTarget(s)}
                                >
                                  <Trash2 className="h-3.5 w-3.5" /> 删除
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            ))
          )}

          {archivedSessions.length > 0 && (
            <div className="pt-2">
              <button
                type="button"
                onClick={() => setShowArchived((v) => !v)}
                className="flex w-full items-center gap-1.5 px-2 py-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] cursor-pointer"
              >
                {showArchived ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                <span>已归档 ({archivedSessions.length})</span>
              </button>
              {showArchived && (
                <div className="mt-0.5 space-y-0.5">
                  {archivedSessions.map((s) => (
                    <div
                      key={s.id}
                      onClick={() => {
                        setActiveView('chat');
                        void switchSession(s.id);
                        closeOnMobile();
                      }}
                      className="group flex items-center justify-between rounded-md px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)] cursor-pointer"
                    >
                      <span className="truncate">{s.title || s.id}</span>
                      <button
                        type="button"
                        title="取消归档"
                        onClick={(e) => {
                          e.stopPropagation();
                          void archiveSession(s.id, false);
                        }}
                        className="opacity-100 md:opacity-0 md:group-hover:opacity-100 rounded p-0.5 hover:bg-[var(--bg-muted)] cursor-pointer"
                      >
                        <ArchiveRestore className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Bottom Navigation Footer (Claude-inspired semantic duotone icons) */}
        <div className="border-t border-[var(--border-subtle)] px-2.5 py-2.5 space-y-1">
          <button
            type="button"
            onClick={() => {
              setCmdPaletteOpen(true);
              closeOnMobile();
            }}
            className="group flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <span className="flex items-center gap-2.5">
              <IconCommand className="fw-icon-pop h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--accent)]" />
              <span>快速搜索与命令</span>
            </span>
            <kbd className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
              Ctrl+K
            </kbd>
          </button>
          <button
            type="button"
            onClick={() => handleNavView('knowledge')}
            className={cn(
              'group flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-xs transition-colors cursor-pointer',
              activeView === 'knowledge'
                ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)] font-medium'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            )}
          >
            <IconPrompt className="fw-icon-pop h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--accent)]" />
            <span>系统提示词</span>
          </button>
          <button
            type="button"
            onClick={() => handleNavView('models')}
            className={cn(
              'group flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-xs transition-colors cursor-pointer',
              activeView === 'models'
                ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)] font-medium'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            )}
          >
            <IconModels className="fw-icon-pop h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--accent)]" />
            <span>模型配置</span>
          </button>
          <button
            type="button"
            onClick={() => handleNavView('settings')}
            className={cn(
              'group flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-xs transition-colors cursor-pointer',
              activeView === 'settings'
                ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)] font-medium'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            )}
          >
            <IconSettings className="fw-icon-pop h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--accent)]" />
            <span>外观与设置</span>
          </button>
        </div>
      </aside>
    </>
  );
}
