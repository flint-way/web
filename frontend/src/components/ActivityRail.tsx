import React from 'react';
import {
  Command,
  Cpu,
  FileText,
  MessageSquare,
  Settings,
} from 'lucide-react';
import { useUIStore } from '@/store/useFlintwayStore';
import type { ActiveView } from '@/lib/types';
import { cn } from '@/lib/utils';

const NAV_ITEMS: Array<{
  id: ActiveView;
  label: string;
  icon: React.ReactNode;
}> = [
  { id: 'chat', label: '问答对话', icon: <MessageSquare className="h-4 w-4" /> },
  { id: 'knowledge', label: '系统提示词', icon: <FileText className="h-4 w-4" /> },
  { id: 'models', label: '模型配置', icon: <Cpu className="h-4 w-4" /> },
  { id: 'settings', label: '外观与设置', icon: <Settings className="h-4 w-4" /> },
];

export function ActivityRail() {
  const { activeView, setActiveView, setCmdPaletteOpen } = useUIStore();

  return (
    <nav
      aria-label="主功能导航"
      className="flex w-11 sm:w-12 shrink-0 flex-col items-center justify-between border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2 select-none"
    >
      <div className="flex flex-col items-center gap-1.5">
        {NAV_ITEMS.map((item) => {
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveView(item.id)}
              title={item.label}
              aria-label={item.label}
              className={cn(
                'relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors cursor-pointer',
                active
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              )}
            >
              {active && (
                <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-[var(--accent)]" />
              )}
              {item.icon}
            </button>
          );
        })}
      </div>

      <div className="flex flex-col items-center gap-2">
        <button
          type="button"
          onClick={() => setCmdPaletteOpen(true)}
          title="命令面板 (Ctrl+Shift+P)"
          aria-label="命令面板"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <Command className="h-3.5 w-3.5" />
        </button>
        <span
          title="Flintway Web 零破坏面问答空间"
          className="rounded bg-[var(--bg-elevated)] px-1 py-0.5 font-mono text-[9px] font-semibold tracking-tight text-[var(--text-muted)] uppercase"
        >
          WEB
        </span>
      </div>
    </nav>
  );
}
