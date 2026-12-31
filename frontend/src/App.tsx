import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, RotateCw } from 'lucide-react';
import { Toaster, toast } from 'sonner';
import {
  clearPendingOAuth,
  exchangeCodeForToken,
  loadPendingOAuth,
  oauthTokenVault,
} from '@/lib/oauthToken';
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

  // 远程 MCP OAuth PKCE 回调：校验 state 后换 token，默认纯内存，
  // 仅授权前显式勾选才进 sessionStorage；处理完清掉 URL 参数。
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    if (!code || !state) return;
    const pending = loadPendingOAuth();
    window.history.replaceState(null, '', window.location.pathname);
    if (!pending || pending.state !== state) {
      clearPendingOAuth();
      toast.error('远程 MCP 授权回调校验失败（state 不匹配或已过期），请重新授权。');
      return;
    }
    void exchangeCodeForToken({
      tokenEndpoint: pending.tokenEndpoint,
      code,
      codeVerifier: pending.codeVerifier,
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      resource: pending.endpoint,
    })
      .then((record) => {
        const mode = oauthTokenVault.set(pending.endpoint, record, {
          rememberInSession: pending.rememberInSession,
        });
        toast.success(
          mode === 'session'
            ? '远程 MCP 授权成功，token 已存入本标签页 sessionStorage。'
            : '远程 MCP 授权成功，token 只保存在页面内存，刷新后需重新授权。'
        );
      })
      .catch((e: Error) => toast.error(e.message))
      .finally(() => clearPendingOAuth());
  }, []);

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
