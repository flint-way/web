import { Monitor, Moon, Sun } from 'lucide-react';
import { useUIStore } from '@/store/useFlintwayStore';
import { Switch } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { ThemePreference } from '@/lib/types';

const THEME_OPTIONS: Array<{ id: ThemePreference; label: string; icon: typeof Sun }> = [
  { id: 'system', label: '跟随系统', icon: Monitor },
  { id: 'light', label: '浅色', icon: Sun },
  { id: 'dark', label: '深色', icon: Moon },
];

export function SettingsPane() {
  const { themePreference, setThemePreference, settings, updateSettings } = useUIStore();
  const scale = Number(settings.scale || 1);

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <div className="text-xs font-semibold text-[var(--text-primary)]">外观与阅读体验</div>
        <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-4">
          <div className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
            <div>
              <div className="font-medium text-[var(--text-primary)]">主题模式</div>
              <div className="text-[11px] text-[var(--text-muted)]">支持自动跟随操作系统明暗外观</div>
            </div>
            <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
              {THEME_OPTIONS.map(({ id, label, icon: Icon }) => {
                const active = themePreference === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setThemePreference(id)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] transition-all cursor-pointer',
                      active
                        ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-medium shadow-xs'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    )}
                  >
                    <Icon className="h-3 w-3" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
            <div>
              <div className="font-medium text-[var(--text-primary)]">界面字号</div>
              <div className="text-[11px] text-[var(--text-muted)]">全局缩放对话正文与界面排版</div>
            </div>
            <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
              {[
                { v: 0.9, l: '紧凑' },
                { v: 1, l: '标准' },
                { v: 1.15, l: '舒适' },
              ].map((item) => (
                <button
                  key={item.v}
                  type="button"
                  onClick={() => updateSettings({ scale: item.v })}
                  className={cn(
                    'rounded-lg px-3 py-1.5 text-[11px] transition-all cursor-pointer',
                    scale === item.v
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)] font-medium shadow-xs'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  )}
                >
                  {item.l}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 py-3 text-xs">
            <div>
              <div className="font-medium text-[var(--text-primary)]">减少界面动效</div>
              <div className="text-[11px] text-[var(--text-muted)]">关闭抽屉滑入、消息浮现与呼吸动画</div>
            </div>
            <Switch
              checked={Boolean(settings.reduceMotion)}
              onCheckedChange={(checked) => updateSettings({ reduceMotion: checked })}
            />
          </div>
        </div>
      </div>

      <div className="space-y-2.5">
        <div className="text-xs font-semibold text-[var(--text-primary)]">快捷键参考</div>
        <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-4 text-xs">
          {[
            ['快速搜索对话与命令', 'Ctrl+K'],
            ['切换左侧历史对话栏', 'Ctrl+B'],
            ['打开外观与设置', 'Ctrl+,'],
            ['发送消息 / 换行', 'Enter / Shift+Enter'],
            ['Web 快捷指令（/kb /web /mermaid）', '/'],
            ['粘贴图片或截图附件', 'Ctrl+V'],
          ].map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-2 py-2.5">
              <span className="text-[var(--text-secondary)]">{k}</span>
              <kbd className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-primary)]">
                {v}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
