import { useEffect, useState } from 'react';
import { BookOpen, Sparkles, X } from 'lucide-react';
import { useUIStore } from '@/store/useFlintwayStore';
import { ArtifactPane } from '@/components/workbench/ArtifactPane';
import { KnowledgePane } from '@/components/workbench/KnowledgePane';

export function RightWorkbench() {
  const { rightOpen, setRightOpen, workbenchTab, setWorkbenchTab } = useUIStore();
  const [width, setWidth] = useState(440);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!dragging) return;
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    const onMove = (e: MouseEvent) => {
      const next = Math.min(760, Math.max(320, window.innerWidth - e.clientX));
      setWidth(next);
    };
    const onUp = () => setDragging(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [dragging]);

  if (!rightOpen) return null;

  const isKnowledge = workbenchTab === 'knowledge';

  return (
    <>
      {/* Pointer-capture shield during resize so iframes cannot swallow mousemove */}
      {dragging && <div className="fixed inset-0 z-50 cursor-col-resize" />}

      {/* Mobile Backdrop */}
      <div
        onClick={() => setRightOpen(false)}
        className="fw-overlay-anim fixed inset-0 z-30 bg-black/50 backdrop-blur-[1px] md:hidden"
      />

      <aside
        style={{ width: `${width}px` }}
        className="fw-slide-right fixed inset-y-0 right-0 z-40 flex h-full max-w-[92vw] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl md:static md:z-auto md:max-w-none md:shadow-none"
      >
        {/* Resize Handle (Desktop) */}
        <div
          onMouseDown={() => setDragging(true)}
          className={`absolute left-0 top-0 bottom-0 z-10 hidden w-1.5 -translate-x-1/2 cursor-col-resize transition-colors md:block ${
            dragging ? 'bg-[var(--accent)]' : 'hover:bg-[var(--accent)]/60'
          }`}
        />

        {/* Header Tabs */}
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-2.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-pressed={!isKnowledge}
              onClick={() => setWorkbenchTab('artifact')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
                !isKnowledge
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Artifact</span>
            </button>
            <button
              type="button"
              aria-pressed={isKnowledge}
              onClick={() => setWorkbenchTab('knowledge')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
                isKnowledge
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>知识库</span>
            </button>
          </div>
          <button
            type="button"
            onClick={() => setRightOpen(false)}
            aria-label="收起右侧面板"
            title="收起右侧面板"
            className="shrink-0 rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3">
          {isKnowledge ? <KnowledgePane /> : <ArtifactPane />}
        </div>
      </aside>
    </>
  );
}
