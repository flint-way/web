import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, RotateCw } from 'lucide-react';
import { Toaster } from 'sonner';
import { extractArtifactsFromContent } from '@flint-way/utils';
import { wasmBridge, type WasmStatusSnapshot } from '@/lib/wasmBridge';
import { FlintwayProvider, useFlintway } from '@/store/useFlintwayStore';
import { FlintLogo } from '@/components/FlintLogo';
import { Titlebar } from '@/components/Titlebar';
import { LeftSidebar } from '@/components/LeftSidebar';
import { ChatPane } from '@/components/ChatPane';
import { ComposerDock } from '@/components/ComposerDock';
import { MainViewHost } from '@/components/MainViewHost';
import { RightWorkbench } from '@/components/RightWorkbench';
import {
  CommandPalette,
  DeleteSessionModal,
  DragDropOverlay,
} from '@/components/Modals';

const VISUAL_KINDS = new Set(['html', 'svg', 'mermaid']);

function syncInitialTheme() {
  if (typeof window === 'undefined') return;
  const saved = localStorage.getItem('flintway_theme');
  const resolved =
    saved === 'light' || saved === 'dark'
      ? saved
      : window.matchMedia?.('(prefers-color-scheme: light)').matches
      ? 'light'
      : 'dark';
  document.documentElement.setAttribute('data-theme', resolved);
  document.documentElement.classList.toggle('dark', resolved === 'dark');
}

function WorkspaceShell() {
  const { theme, entries, currentSessionId, openWorkbenchTab, interview, pendingConfirm, pendingPlan } =
    useFlintway();
  const seenVisualIdsRef = useRef<Set<string>>(new Set());
  const lastSessionRef = useRef<string>('');

  // 仅在桌面端且当前会话新产出可视化 Artifact（HTML/SVG/Mermaid）时自动展开右侧预览窗，避免普通表格抢占屏幕
  useEffect(() => {
    const visualIds: string[] = [];
    for (const entry of entries) {
      if (entry.kind !== 'assistant' || !entry.data.content) continue;
      const found = extractArtifactsFromContent(entry.data.id, entry.data.content);
      for (const art of found) {
        if (VISUAL_KINDS.has(art.kind)) {
          visualIds.push(art.id);
        }
      }
    }

    // 切换会话时仅记录已有 ID，不因加载历史会话而自动弹出
    if (lastSessionRef.current !== currentSessionId) {
      lastSessionRef.current = currentSessionId;
      seenVisualIdsRef.current = new Set(visualIds);
      return;
    }

    let hasNewVisual = false;
    for (const id of visualIds) {
      if (!seenVisualIdsRef.current.has(id)) {
        seenVisualIdsRef.current.add(id);
        hasNewVisual = true;
      }
    }

    if (hasNewVisual && typeof window !== 'undefined' && window.innerWidth >= 768) {
      openWorkbenchTab('artifact');
    }
  }, [entries, currentSessionId, openWorkbenchTab]);

  const hasMessages =
    entries.some((e) => e.kind === 'user' || e.kind === 'assistant' || e.kind === 'proactive') ||
    Boolean(interview || pendingConfirm || pendingPlan);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-base)] text-[var(--text-primary)]">
      <Titlebar />
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <LeftSidebar />
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <ChatPane />
          {hasMessages && <ComposerDock />}
        </main>
        <RightWorkbench />
      </div>

      <MainViewHost />
      <CommandPalette />
      <DeleteSessionModal />
      <DragDropOverlay />
      <Toaster theme={theme} position="bottom-right" richColors closeButton />
    </div>
  );
}

export default function App() {
  const [wasmState, setWasmState] = useState<WasmStatusSnapshot>(() => wasmBridge.getStatus());

  useEffect(() => {
    syncInitialTheme();
    const unsub = wasmBridge.subscribeStatus(setWasmState);
    void wasmBridge.ready().catch(() => {});
    return unsub;
  }, []);

  if (wasmState.status === 'error') {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[var(--bg-base)] px-4 text-[var(--text-primary)]">
        <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-card)]">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--danger)]/12 text-[var(--danger)]">
              <AlertCircle className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                WebAssembly 运行时初始化失败
              </h2>
              <p className="break-words text-xs leading-relaxed text-[var(--text-secondary)]">
                {wasmState.error || '无法加载或初始化 flintway.wasm，请检查静态资源或浏览器 WebAssembly 支持。'}
              </p>
            </div>
          </div>
          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => void wasmBridge.retry().catch(() => {})}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--accent-fg)] shadow-xs transition-colors hover:bg-[var(--accent-hover)] cursor-pointer"
            >
              <RotateCw className="h-3.5 w-3.5" />
              <span>重试加载</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (wasmState.status !== 'ready') {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center gap-4 bg-[var(--bg-base)] px-4 text-[var(--text-primary)]">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xs">
          <FlintLogo className="h-7 w-7" active />
        </div>
        <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
          <span>正在加载 Flintway WebAssembly 核心引擎与本地知识库…</span>
        </div>
      </div>
    );
  }

  return (
    <FlintwayProvider>
      <WorkspaceShell />
    </FlintwayProvider>
  );
}
