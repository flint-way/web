import { useEffect, useState } from 'react';
import { Globe, Monitor, Moon, ShieldCheck, Sun } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useUIStore } from '@/store/useFlintwayStore';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { ThemePreference, WebRuntimeSettings } from '@/lib/types';
import { CapabilityListSection, RemoteMcpSection } from './WebCapabilities';
import { proxyTokenWarning } from '@/lib/oauthToken';

const THEME_OPTIONS: Array<{ id: ThemePreference; label: string; icon: typeof Sun }> = [
  { id: 'system', label: '跟随系统', icon: Monitor },
  { id: 'light', label: '浅色', icon: Sun },
  { id: 'dark', label: '深色', icon: Moon },
];

export function SettingsPane() {
  const { themePreference, setThemePreference, settings, updateSettings } = useUIStore();
  const scale = Number(settings.scale || 1);

  const [webSettings, setWebSettings] = useState<WebRuntimeSettings>({
    search_api_url: '',
    web_fetch_proxy_url: '',
    rag_force_tfidf: false,
  });
  const [savedWebSettings, setSavedWebSettings] = useState<WebRuntimeSettings>({
    search_api_url: '',
    web_fetch_proxy_url: '',
    rag_force_tfidf: false,
  });
  const [loadingWeb, setLoadingWeb] = useState(true);
  const [savingWeb, setSavingWeb] = useState(false);

  useEffect(() => {
    let alive = true;
    void api
      .getWebSettings()
      .then((res) => {
        if (!alive) return;
        const normalized: WebRuntimeSettings = {
          search_api_url: res.search_api_url || '',
          web_fetch_proxy_url: res.web_fetch_proxy_url || '',
          rag_force_tfidf: Boolean(res.rag_force_tfidf),
        };
        setWebSettings(normalized);
        setSavedWebSettings(normalized);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoadingWeb(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const isWebDirty =
    webSettings.search_api_url.trim() !== savedWebSettings.search_api_url.trim() ||
    webSettings.web_fetch_proxy_url.trim() !== savedWebSettings.web_fetch_proxy_url.trim() ||
    webSettings.rag_force_tfidf !== savedWebSettings.rag_force_tfidf;

  const handleSaveWebSettings = async () => {
    if (savingWeb || !isWebDirty) return;
    setSavingWeb(true);
    try {
      const saved = await api.setWebSettings({
        search_api_url: webSettings.search_api_url.trim(),
        web_fetch_proxy_url: webSettings.web_fetch_proxy_url.trim(),
        rag_force_tfidf: webSettings.rag_force_tfidf,
      });
      const normalized: WebRuntimeSettings = {
        search_api_url: saved.search_api_url || '',
        web_fetch_proxy_url: saved.web_fetch_proxy_url || '',
        rag_force_tfidf: Boolean(saved.rag_force_tfidf),
      };
      setWebSettings(normalized);
      setSavedWebSettings(normalized);
      toast.success('Web 运行与代理设置已保存');
    } catch (e) {
      toast.error('保存设置失败: ' + (e as Error).message);
    } finally {
      setSavingWeb(false);
    }
  };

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

      {/* Web Runtime & Proxy Settings */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
            <Globe className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>Web 运行与代理设置</span>
          </div>
          {isWebDirty && (
            <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--accent-hover)]">
              未保存更改
            </span>
          )}
        </div>

        <div className="space-y-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-4 text-xs">
          <div className="space-y-1.5">
            <label className="font-medium text-[var(--text-primary)]">
              联网搜索 API 地址 (search_api_url)
            </label>
            <Input
              disabled={loadingWeb}
              value={webSettings.search_api_url}
              onChange={(e) =>
                setWebSettings((prev) => ({ ...prev, search_api_url: e.target.value }))
              }
              placeholder="https://your-searxng.example.com/search"
              className="h-9 font-mono text-xs"
            />
            <div className="text-[11px] text-[var(--text-muted)]">
              供 <code className="font-mono">search</code> 工具调用的 JSON 搜索接口（需支持浏览器 CORS）。
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="font-medium text-[var(--text-primary)]">
              网页抓取代理地址 (web_fetch_proxy_url)
            </label>
            <Input
              disabled={loadingWeb}
              value={webSettings.web_fetch_proxy_url}
              onChange={(e) =>
                setWebSettings((prev) => ({ ...prev, web_fetch_proxy_url: e.target.value }))
              }
              placeholder="https://your-cors-proxy.example.com/?url="
              className="h-9 font-mono text-xs"
            />
            <div className="text-[11px] text-[var(--text-muted)]">
              可选 CORS 代理前缀（支持 <code className="font-mono">{'{url}'}</code> 占位符或自动拼接 <code className="font-mono">?url=</code>），用于绕过目标网页跨域限制。
            </div>
            {proxyTokenWarning(webSettings.web_fetch_proxy_url) && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                {proxyTokenWarning(webSettings.web_fetch_proxy_url)}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
            <div>
              <div className="font-medium text-[var(--text-primary)]">
                强制离线 TF-IDF 知识库检索 (rag_force_tfidf)
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                开启后跳过远端 Embeddings 接口，始终在本地使用 TF-IDF 检索知识库
              </div>
            </div>
            <Switch
              disabled={loadingWeb}
              checked={webSettings.rag_force_tfidf}
              onCheckedChange={(checked) =>
                setWebSettings((prev) => ({ ...prev, rag_force_tfidf: checked }))
              }
            />
          </div>

          <div className="flex items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <div>
              当前运行在纯浏览器 WebAssembly 模式，无后端服务进程。所有对话、知识库文档、模型配置与 API Key 均仅保存在本地浏览器 IndexedDB（<code className="font-mono">flintway_web_v1</code>）中；直连模型或外部网页需服务端开启 CORS（如本地 Ollama 需设置 <code className="font-mono">OLLAMA_ORIGINS=*</code>）。
            </div>
          </div>

          <div className="flex justify-end">
            <Button
              size="sm"
              disabled={loadingWeb || savingWeb || !isWebDirty}
              onClick={() => void handleSaveWebSettings()}
            >
              {savingWeb ? '保存中…' : '保存 Web 设置'}
            </Button>
          </div>
        </div>
      </div>

      <CapabilityListSection />

      <RemoteMcpSection />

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
