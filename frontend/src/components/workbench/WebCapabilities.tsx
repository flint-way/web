import { useMemo, useState } from 'react';
import { AlertTriangle, ListChecks, PlugZap } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  AVAILABILITY_LABEL,
  WEB_CAPABILITIES,
  type CapabilityAvailability,
} from '@/lib/capabilities';
import {
  MEMORY_TOKEN_NOTE,
  SESSION_TOKEN_RISK,
  buildAuthorizationUrl,
  createOAuthState,
  createPkcePair,
  discoverOAuthMetadata,
  oauthTokenVault,
  proxyTokenWarning,
  savePendingOAuth,
  validateRemoteMcpEndpoint,
} from '@/lib/oauthToken';

const BADGE_CLASS: Record<CapabilityAvailability, string> = {
  web: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  conditional: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  desktop: 'bg-[var(--bg-surface)] text-[var(--text-muted)]',
};

/** 能力清单：web 能做什么、有条件做什么、什么必须去桌面端。 */
export function CapabilityListSection() {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
        <ListChecks className="h-3.5 w-3.5 text-[var(--accent)]" />
        <span>能力清单（web 形态）</span>
      </div>
      <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-4">
        {WEB_CAPABILITIES.map((cap) => (
          <div key={cap.id} className="flex items-start justify-between gap-3 py-2.5 text-xs">
            <div className="min-w-0">
              <div className="font-medium text-[var(--text-primary)]">{cap.name}</div>
              <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                {cap.note}
              </div>
            </div>
            <span
              className={cn(
                'shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium',
                BADGE_CLASS[cap.availability]
              )}
            >
              {AVAILABILITY_LABEL[cap.availability]}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * 远程 MCP：仅 CORS + OAuth PKCE。本地 stdio 在校验层直接判
 * 需桌面端；token 默认纯内存，sessionStorage 仅显式勾选；
 * 自填代理必须先确认「代理可见 token」才允许发起授权。
 */
export function RemoteMcpSection() {
  const [endpoint, setEndpoint] = useState('');
  const [clientId, setClientId] = useState('');
  const [proxyUrl, setProxyUrl] = useState('');
  const [rememberInSession, setRememberInSession] = useState(false);
  const [proxyAcked, setProxyAcked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tokenTick, setTokenTick] = useState(0);

  const warning = useMemo(() => proxyTokenWarning(proxyUrl), [proxyUrl]);
  const validation = useMemo(
    () => (endpoint.trim() ? validateRemoteMcpEndpoint(endpoint) : null),
    [endpoint]
  );
  const tokenMode = useMemo(() => {
    void tokenTick;
    const v = validateRemoteMcpEndpoint(endpoint);
    return v.ok ? oauthTokenVault.mode(v.url) : null;
  }, [endpoint, tokenTick]);

  const canConnect =
    !busy &&
    validation?.ok === true &&
    clientId.trim().length > 0 &&
    (!warning || proxyAcked);

  const handleConnect = async () => {
    const v = validateRemoteMcpEndpoint(endpoint);
    if (!v.ok) {
      setError(v.error);
      return;
    }
    if (warning && !proxyAcked) {
      setError('请先确认代理可见 token 的风险，或清空代理直连。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const meta = await discoverOAuthMetadata(v.url);
      const pkce = await createPkcePair();
      const state = createOAuthState();
      const redirectUri = `${window.location.origin}${window.location.pathname}`;
      savePendingOAuth({
        endpoint: v.url,
        tokenEndpoint: meta.tokenEndpoint,
        clientId: clientId.trim(),
        redirectUri,
        state,
        codeVerifier: pkce.codeVerifier,
        rememberInSession,
      });
      window.location.assign(
        buildAuthorizationUrl({
          authorizationEndpoint: meta.authorizationEndpoint,
          clientId: clientId.trim(),
          redirectUri,
          scope: meta.scope,
          resource: v.url,
          state,
          codeChallenge: pkce.codeChallenge,
        })
      );
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const handleClearToken = () => {
    const v = validateRemoteMcpEndpoint(endpoint);
    if (v.ok) oauthTokenVault.clear(v.url);
    setTokenTick((t) => t + 1);
    toast.success('已清除该远程 MCP 的 token（内存与 sessionStorage）');
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
        <PlugZap className="h-3.5 w-3.5 text-[var(--accent)]" />
        <span>远程 MCP（仅 CORS + PKCE）</span>
      </div>
      <div className="space-y-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] p-4 text-xs">
        <div className="text-[11px] leading-relaxed text-[var(--text-muted)]">
          web 只支持服务端开启 CORS 且走 OAuth 2.1 PKCE（S256）的远程 MCP；
          本地 stdio MCP 与定时任务（cron）需桌面端运行。{MEMORY_TOKEN_NOTE}
          工具执行通道接通 wasm 前，此处只完成授权与 token 保管，不假装已挂载工具。
        </div>

        <div className="space-y-1.5">
          <label className="font-medium text-[var(--text-primary)]">远程 MCP 服务地址</label>
          <Input
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
            placeholder="https://mcp.example.com/mcp"
            className="h-9 font-mono text-xs"
          />
          {validation && !validation.ok && (
            <div className="text-[11px] text-red-500">{validation.error}</div>
          )}
          {tokenMode && (
            <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
              <span>
                已持有 token（{tokenMode === 'session' ? 'sessionStorage，本标签页' : '纯内存'}）
              </span>
              <button
                type="button"
                onClick={handleClearToken}
                className="cursor-pointer text-red-500 hover:underline"
              >
                清除 token
              </button>
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <label className="font-medium text-[var(--text-primary)]">OAuth Client ID</label>
          <Input
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="服务方为浏览器应用注册的 client_id"
            className="h-9 font-mono text-xs"
          />
          <div className="text-[11px] text-[var(--text-muted)]">
            公开客户端 + PKCE，无 client secret；不要把任何密钥填进浏览器。
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="font-medium text-[var(--text-primary)]">
            自填代理地址（可选，不保存）
          </label>
          <Input
            value={proxyUrl}
            onChange={(e) => {
              setProxyUrl(e.target.value);
              setProxyAcked(false);
            }}
            placeholder="https://your-cors-proxy.example.com/?url="
            className="h-9 font-mono text-xs"
          />
          {warning && (
            <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                <span>{warning}</span>
              </div>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={proxyAcked}
                  onChange={(e) => setProxyAcked(e.target.checked)}
                  className="mt-0.5 accent-[var(--accent)]"
                />
                <span>我理解代理可见 token，且该代理由我信任，仍要经它连接</span>
              </label>
            </div>
          )}
        </div>

        <label className="flex cursor-pointer items-start gap-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={rememberInSession}
            onChange={(e) => setRememberInSession(e.target.checked)}
            className="mt-0.5 accent-[var(--accent)]"
          />
          <span>
            <span className="font-medium text-[var(--text-primary)]">
              在本标签页会话内记住 token（sessionStorage）
            </span>
            <span className="block text-[var(--text-muted)]">{SESSION_TOKEN_RISK}</span>
          </span>
        </label>

        {error && <div className="text-[11px] leading-relaxed text-red-500">{error}</div>}

        <div className="flex justify-end">
          <Button size="sm" disabled={!canConnect} onClick={() => void handleConnect()}>
            {busy ? '正在发现授权端点…' : 'PKCE 授权连接'}
          </Button>
        </div>
      </div>
    </div>
  );
}
