import { useEffect, useMemo, useState } from 'react';
import { Command } from 'cmdk';
import { MessageSquare, Search, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { useFlintway } from '@/store/useFlintwayStore';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export function CommandPalette() {
  const {
    cmdPaletteOpen,
    setCmdPaletteOpen,
    sessions,
    currentSessionId,
    createSession,
    switchSession,
    setActiveView,
    toggleTheme,
    setThemePreference,
    setLeftCollapsed,
    openWorkbenchTab,
    queuedCount,
    clearQueue,
    pickAttachments,
    recordTaskHistory,
  } = useFlintway();

  const recentSessions = useMemo(
    () => sessions.filter((s) => !s.archived).slice(0, 20),
    [sessions]
  );

  const commands = useMemo(
    () => [
      {
        name: '新建空白对话',
        hint: '对话',
        run: () => {
          setActiveView('chat');
          void createSession('');
        },
      },
      {
        name: '打开右侧知识库面板',
        hint: 'RAG',
        run: () => openWorkbenchTab('knowledge'),
      },
      {
        name: '打开右侧 Artifact 预览窗',
        hint: 'Artifact',
        run: () => openWorkbenchTab('artifact'),
      },
      {
        name: '上传文档或图片附件 (PDF / MD / TXT / 图片)',
        hint: '上传',
        run: () => void pickAttachments(),
      },
      {
        name: '切换深 / 浅主题',
        hint: '外观',
        run: () => toggleTheme(),
      },
      {
        name: '主题跟随系统',
        hint: '外观',
        run: () => {
          setThemePreference('system');
          toast.success('已切换为跟随系统主题');
        },
      },
      {
        name: '切换左侧历史对话栏',
        hint: 'Ctrl+B',
        run: () => setLeftCollapsed((v) => !v),
      },
      {
        name: '打开系统提示词',
        hint: '提示词',
        run: () => openWorkbenchTab('config'),
      },
      {
        name: '打开模型配置',
        hint: '模型',
        run: () => openWorkbenchTab('models'),
      },
      {
        name: '打开外观与设置',
        hint: 'Ctrl+,',
        run: () => openWorkbenchTab('settings'),
      },
      ...(queuedCount > 0
        ? [
            {
              name: '清空插队队列',
              hint: 'Queue',
              run: () => void clearQueue(),
            },
          ]
        : []),
      {
        name: '关于 Flintway Web',
        hint: '品牌',
        run: () => toast.info('Flintway Web · 极简、零破坏面问答与知识空间'),
      },
    ],
    [
      setActiveView,
      createSession,
      toggleTheme,
      setThemePreference,
      setLeftCollapsed,
      openWorkbenchTab,
      pickAttachments,
      queuedCount,
      clearQueue,
    ]
  );

  return (
    <Dialog open={cmdPaletteOpen} onOpenChange={setCmdPaletteOpen}>
      <DialogContent className="max-w-lg overflow-hidden p-0">
        <Command className="flex flex-col bg-[var(--bg-surface)] text-[var(--text-primary)]">
          <div className="flex items-center border-b border-[var(--border-subtle)] px-3">
            <Search className="mr-2 h-4 w-4 shrink-0 text-[var(--text-muted)]" />
            <Command.Input
              autoFocus
              placeholder="搜索历史对话或快捷命令…"
              className="h-10 w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
          </div>
          <Command.List className="max-h-80 overflow-y-auto p-1.5">
            <Command.Empty className="py-6 text-center text-xs text-[var(--text-muted)]">
              没有匹配的对话或命令
            </Command.Empty>
            {recentSessions.length > 0 && (
              <Command.Group
                heading="历史对话"
                className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-[var(--text-muted)]"
              >
                {recentSessions.map((s) => {
                  const title = s.title || s.id;
                  const isCurrent = s.id === currentSessionId;
                  return (
                    <Command.Item
                      key={s.id}
                      value={`会话 对话 ${title} ${s.id}`}
                      onSelect={() => {
                        setCmdPaletteOpen(false);
                        setActiveView('chat');
                        void switchSession(s.id);
                      }}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-xs aria-selected:bg-[var(--accent-soft)] aria-selected:text-[var(--accent-hover)]"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <MessageSquare className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        <span className="truncate">{title}</span>
                      </span>
                      {isCurrent && (
                        <span className="shrink-0 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                          当前
                        </span>
                      )}
                    </Command.Item>
                  );
                })}
              </Command.Group>
            )}
            <Command.Group
              heading="快捷操作"
              className="mt-1 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-[var(--text-muted)]"
            >
              {commands.map((c) => (
                <Command.Item
                  key={c.name}
                  value={`${c.name} ${c.hint}`}
                  onSelect={() => {
                    setCmdPaletteOpen(false);
                    c.run();
                    recordTaskHistory(c.name);
                  }}
                  className="flex cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-xs aria-selected:bg-[var(--accent-soft)] aria-selected:text-[var(--accent-hover)]"
                >
                  <span>{c.name}</span>
                  <span className="text-[11px] text-[var(--text-muted)]">{c.hint}</span>
                </Command.Item>
              ))}
            </Command.Group>
          </Command.List>
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-3 py-1.5 text-[10px] text-[var(--text-muted)]">
            <span>↑↓ 选择 · Enter 执行 · Esc 关闭</span>
            <span>Ctrl+K / Ctrl+Shift+P</span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteSessionModal() {
  const { deleteSessionTarget, setDeleteSessionTarget, deleteSession } = useFlintway();

  return (
    <Dialog
      open={Boolean(deleteSessionTarget)}
      onOpenChange={(open) => {
        if (!open) setDeleteSessionTarget(null);
      }}
    >
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>删除会话</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-[var(--text-secondary)]">
          确定删除会话「{deleteSessionTarget?.title || deleteSessionTarget?.id}」吗？此操作不可恢复。
        </p>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setDeleteSessionTarget(null)}>
            取消
          </Button>
          <Button
            variant="destructive"
            onClick={async () => {
              const target = deleteSessionTarget;
              setDeleteSessionTarget(null);
              if (target) await deleteSession(target.id);
            }}
          >
            删除
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DragDropOverlay() {
  const { uploadFiles, caps } = useFlintway();
  const [active, setActive] = useState(false);

  useEffect(() => {
    if (caps.hostBridge) return; // 桌面端由 Wails EnableFileDrop 零拷贝接管
    let depth = 0;

    const isFileDrag = (e: DragEvent) =>
      Array.from(e.dataTransfer?.types || []).includes('Files');
    const isInsideKnowledge = (target: EventTarget | null) =>
      target instanceof Element && Boolean(target.closest('[data-knowledge-dropzone="true"]'));

    const onDragEnter = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      if (isInsideKnowledge(e.target)) {
        depth = 0;
        setActive(false);
        return;
      }
      e.preventDefault();
      depth += 1;
      setActive(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      if (isInsideKnowledge(e.target)) {
        setActive(false);
        return;
      }
      e.preventDefault();
      setActive(true);
    };

    const onDragLeave = (e: DragEvent) => {
      if (isInsideKnowledge(e.target)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setActive(false);
    };

    const onDrop = (e: DragEvent) => {
      depth = 0;
      setActive(false);
      if (isInsideKnowledge(e.target)) return;
      if (!isFileDrag(e)) return;
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length) void uploadFiles(files);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [uploadFiles, caps.hostBridge]);

  if (!active) return null;

  return (
    <div className="fw-overlay-anim fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4">
      <div className="fw-popover-anim flex flex-col items-center gap-2.5 rounded-2xl border-2 border-dashed border-[var(--accent)]/80 bg-[var(--bg-surface)]/95 px-12 py-9 text-center shadow-2xl">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
          <Upload className="h-6 w-6" />
        </div>
        <div className="text-sm font-semibold text-[var(--text-primary)]">松开即可添加为对话附件</div>
        <div className="text-xs text-[var(--text-muted)]">支持图片、PDF、Markdown、JSON 与纯文本文件</div>
      </div>
    </div>
  );
}
