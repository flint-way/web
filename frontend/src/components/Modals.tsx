import React, { useEffect, useMemo, useState } from 'react';
import { Command } from 'cmdk';
import { ArrowUp, Folder, FolderOpen, Search, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { createWindowFileDropListener } from '@flint-way/utils';
import { useFlintway } from '@/store/useFlintwayStore';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import type { WorkspaceBrowseData } from '@/lib/types';

export function CommandPalette() {
  const {
    cmdPaletteOpen,
    setCmdPaletteOpen,
    setNewSessionModalOpen,
    toggleTheme,
    setLeftCollapsed,
    openWorkbenchTab,
    clearQueue,
    pickAttachments,
    recordTaskHistory,
  } = useFlintway();

  const commands = useMemo(
    () => [
      {
        name: '新建会话',
        hint: 'Ctrl+K',
        run: () => setNewSessionModalOpen(true),
      },
      {
        name: '切换深 / 浅主题',
        hint: '外观',
        run: () => toggleTheme(),
      },
      {
        name: '切换左侧历史会话栏',
        hint: 'Ctrl+B',
        run: () => setLeftCollapsed((v) => !v),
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
        name: '打开知识库与提示词',
        hint: '知识库',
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
      {
        name: '清空插队队列',
        hint: 'Queue',
        run: () => void clearQueue(),
      },
      {
        name: '关于 Flintway Web',
        hint: '品牌',
        run: () => toast.info('Flintway Web · 极简、零破坏面问答与知识空间'),
      },
    ],
    [
      setNewSessionModalOpen,
      toggleTheme,
      setLeftCollapsed,
      openWorkbenchTab,
      pickAttachments,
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
              placeholder="搜索命令…"
              className="h-10 w-full bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
          </div>
          <Command.List className="max-h-72 overflow-y-auto p-1.5">
            <Command.Empty className="py-6 text-center text-xs text-[var(--text-muted)]">
              没有匹配的命令
            </Command.Empty>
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
          </Command.List>
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-3 py-1.5 text-[10px] text-[var(--text-muted)]">
            <span>↑↓ 选择 · Enter 执行 · Esc 关闭</span>
            <span>Ctrl+Shift+P</span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

export function WorkspaceBrowserModal() {
  const { workspaceModalOpen, setWorkspaceModalOpen, workdir, changeWorkspace } = useFlintway();
  const [pathInput, setPathInput] = useState('');
  const [data, setData] = useState<WorkspaceBrowseData | null>(null);
  const [loading, setLoading] = useState(false);

  const browse = async (target?: string) => {
    setLoading(true);
    try {
      const res = await api.browseWorkspace(target);
      if (!res.ok) throw new Error(res.error || '无法读取目录');
      setData(res);
      setPathInput(res.path);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (workspaceModalOpen) {
      void browse(workdir || '');
    }
  }, [workspaceModalOpen, workdir]);

  const handleChoose = async () => {
    if (!data?.path) return;
    const ok = await changeWorkspace(data.path);
    if (ok) setWorkspaceModalOpen(false);
  };

  return (
    <Dialog open={workspaceModalOpen} onOpenChange={setWorkspaceModalOpen}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>选择工作区目录</DialogTitle>
        </DialogHeader>
        <div className="space-y-2.5">
          <div className="flex gap-2">
            <Input
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void browse(pathInput.trim());
                }
              }}
              placeholder="输入目录路径，回车前往"
            />
            <Button variant="secondary" size="sm" onClick={() => void browse(pathInput.trim())}>
              前往
            </Button>
          </div>

          {data?.roots && data.roots.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {data.roots.map((r) => (
                <button
                  key={r.path}
                  type="button"
                  onClick={() => void browse(r.path)}
                  className={cn(
                    'rounded-md border px-2 py-0.5 text-[11px] cursor-pointer',
                    r.path === data.path
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-hover)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                  )}
                >
                  {r.name}
                </button>
              ))}
            </div>
          )}

          <div className="h-56 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] p-1.5 space-y-0.5">
            {loading ? (
              <div className="py-10 text-center text-xs text-[var(--text-muted)]">读取目录中…</div>
            ) : (
              <>
                {data?.parent && (
                  <button
                    type="button"
                    onClick={() => void browse(data.parent)}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                    <span>上一级</span>
                  </button>
                )}
                {(data?.dirs || []).map((d) => (
                  <button
                    key={d.path}
                    type="button"
                    onClick={() => void browse(d.path)}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <Folder className="h-3.5 w-3.5 text-amber-400" />
                    <span className="truncate">{d.name}</span>
                  </button>
                ))}
                {!data?.parent && (!data?.dirs || data.dirs.length === 0) && (
                  <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                    没有可进入的子目录
                  </div>
                )}
              </>
            )}
          </div>
        </div>
        <DialogFooter className="justify-between">
          <span className="max-w-[240px] truncate font-mono text-[11px] text-[var(--text-muted)]">
            {data?.path || ''}
          </span>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => setWorkspaceModalOpen(false)}>
              取消
            </Button>
            <Button onClick={handleChoose}>选择此目录</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function NewSessionModal() {
  const { newSessionModalOpen, setNewSessionModalOpen, createSession } = useFlintway();
  const [title, setTitle] = useState('');

  useEffect(() => {
    if (newSessionModalOpen) setTitle('');
  }, [newSessionModalOpen]);

  const handleCreate = async () => {
    setNewSessionModalOpen(false);
    await createSession(title.trim() || '新会话');
  };

  return (
    <Dialog open={newSessionModalOpen} onOpenChange={setNewSessionModalOpen}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>新建对话</DialogTitle>
        </DialogHeader>
        <div className="space-y-2">
          <label className="text-xs text-[var(--text-secondary)]">会话标题</label>
          <Input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleCreate();
              }
            }}
            placeholder="例如：核心引擎重构"
          />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setNewSessionModalOpen(false)}>
            取消
          </Button>
          <Button onClick={handleCreate}>创建</Button>
        </DialogFooter>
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
    return createWindowFileDropListener({
      onActiveChange: setActive,
      onDropFiles: (files) => void uploadFiles(files),
    });
  }, [uploadFiles, caps.hostBridge]);

  if (!active) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs">
      <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-[var(--accent)] bg-[var(--bg-surface)] px-10 py-8 text-center shadow-2xl">
        <Upload className="h-8 w-8 text-[var(--accent)]" />
        <div className="text-sm font-semibold text-[var(--text-primary)]">松开以添加附件</div>
        <div className="text-xs text-[var(--text-muted)]">支持图片、PDF、Markdown 与文本文件</div>
      </div>
    </div>
  );
}
