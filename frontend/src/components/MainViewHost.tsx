import React from 'react';
import { Cpu, ScrollText, Settings } from 'lucide-react';
import { useUIStore } from '@/store/useFlintwayStore';
import type { ActiveView } from '@/lib/types';
import { ModelsPane } from '@/components/workbench/ModelsPane';
import { ConfigPane } from '@/components/workbench/ConfigPane';
import { SettingsPane } from '@/components/workbench/SettingsPane';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

type SettingsTab = 'models' | 'knowledge' | 'settings';

const SETTINGS_TABS: Array<{
  id: SettingsTab;
  label: string;
  desc: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'models',
    label: '模型配置',
    desc: '管理模型端点、API Key 与默认推理模型',
    icon: <Cpu className="h-4 w-4" />,
  },
  {
    id: 'knowledge',
    label: '系统提示词',
    desc: '自定义全局 System Prompt，塑形回答风格与角色',
    icon: <ScrollText className="h-4 w-4" />,
  },
  {
    id: 'settings',
    label: '外观与设置',
    desc: '调整主题、字号、动效偏好与快捷键参考',
    icon: <Settings className="h-4 w-4" />,
  },
];

function resolveSettingsTab(view: ActiveView): SettingsTab {
  if (view === 'models' || view === 'knowledge' || view === 'settings') {
    return view;
  }
  return 'settings';
}

export function MainViewHost() {
  const { activeView, setActiveView } = useUIStore();
  const isOpen = activeView !== 'chat';
  const currentTab = resolveSettingsTab(activeView);
  const currentMeta = SETTINGS_TABS.find((t) => t.id === currentTab) || SETTINGS_TABS[0];

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) setActiveView('chat');
      }}
    >
      <DialogContent className="flex h-[min(82vh,680px)] max-w-4xl flex-col overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <span className="text-[var(--accent)]">{currentMeta.icon}</span>
            <span>{currentMeta.label}</span>
            <span className="hidden sm:inline text-xs font-normal text-[var(--text-muted)]">
              · {currentMeta.desc}
            </span>
          </DialogTitle>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Left Tab Rail (Top Bar on Mobile) */}
          <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--bg-base)]/60 p-2 md:w-48 md:flex-col md:border-b-0 md:border-r md:p-2.5">
            {SETTINGS_TABS.map((tab) => {
              const active = currentTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveView(tab.id)}
                  className={cn(
                    'flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-xs transition-colors cursor-pointer md:w-full',
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)] font-medium'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  )}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Content Area */}
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {currentTab === 'models' && <ModelsPane />}
            {currentTab === 'knowledge' && <ConfigPane />}
            {currentTab === 'settings' && <SettingsPane />}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
