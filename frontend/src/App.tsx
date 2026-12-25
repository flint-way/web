import { useEffect, useRef } from 'react';
import { Toaster } from 'sonner';
import { extractArtifactsFromContent } from '@flint-way/utils';
import { FlintwayProvider, useFlintway } from '@/store/useFlintwayStore';
import { Titlebar } from '@/components/Titlebar';
import { ActivityRail } from '@/components/ActivityRail';
import { LeftSidebar } from '@/components/LeftSidebar';
import { ChatPane } from '@/components/ChatPane';
import { ComposerDock } from '@/components/ComposerDock';
import { MainViewHost } from '@/components/MainViewHost';
import { RightWorkbench } from '@/components/RightWorkbench';
import {
  CommandPalette,
  DeleteSessionModal,
  DragDropOverlay,
  NewSessionModal,
} from '@/components/Modals';

const VISUAL_KINDS = new Set(['html', 'svg', 'mermaid', 'table']);

function WorkspaceShell() {
  const { theme, activeView, entries, currentSessionId, openWorkbenchTab } = useFlintway();
  const seenVisualIdsRef = useRef<Set<string>>(new Set());
  const lastSessionRef = useRef<string>('');

  // 仅在桌面端且当前会话新产出可视化 Artifact（HTML/SVG/Mermaid/表格）时自动展开右侧预览窗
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

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-base)] text-[var(--text-primary)]">
      <Titlebar />
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <ActivityRail />
        {activeView === 'chat' && <LeftSidebar />}
        {activeView === 'chat' ? (
          <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
            <ChatPane />
            <ComposerDock />
          </main>
        ) : (
          <MainViewHost />
        )}
        <RightWorkbench />
      </div>

      <CommandPalette />
      <NewSessionModal />
      <DeleteSessionModal />
      <DragDropOverlay />
      <Toaster theme={theme} position="bottom-right" richColors closeButton />
    </div>
  );
}

export default function App() {
  return (
    <FlintwayProvider>
      <WorkspaceShell />
    </FlintwayProvider>
  );
}
