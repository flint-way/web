/**
 * 远程 MCP 的 OAuth token 保管与 PKCE 授权（阶段 2 诚实降级）。
 *
 * 红线：
 * - token 默认纯内存：不落 localStorage、不落 IndexedDB，刷新即丢；
 * - 仅当用户显式勾选「在本标签页会话内记住」才写 sessionStorage，
 *   且 UI 必须同时明示风险（SESSION_TOKEN_RISK）；
 * - localStorage 永不写 token，启动时清掉历史遗留的同前缀键；
 * - 远程 MCP 只走 CORS + OAuth 2.1 PKCE（S256）：本地 stdio
 *   直接判「需桌面端」，不提供静态密钥直填入口；
 * - 自填代理会看到 Authorization 头，连接前必须警示并确认。
 */

export interface OAuthTokenRecord {
  accessToken: string;
  refreshToken?: string;
  tokenType?: string;
  scope?: string;
  /** unix 毫秒；缺省表示服务端未给过期时间。 */
  expiresAt?: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key?(index: number): string | null;
  readonly length?: number;
}

const SESSION_PREFIX = 'flintway_oauth_token:';
const PENDING_KEY = 'flintway_oauth_pending';

export const SESSION_TOKEN_RISK =
  '勾选后 token 会存入本标签页的 sessionStorage：同源脚本可读取，关闭标签页自动清除；共享电脑或不可信页面环境请勿勾选。不勾选则 token 只放内存，刷新页面即失效、需重新授权。';

export const MEMORY_TOKEN_NOTE =
  'token 默认只保存在页面内存中，不写入 localStorage / IndexedDB；刷新或关闭页面后即失效。';

function defaultSessionStorage(): StorageLike | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

function defaultLocalStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export type TokenStorageMode = 'memory' | 'session';

export class OAuthTokenVault {
  private memory = new Map<string, OAuthTokenRecord>();
  private session: StorageLike | null;

  constructor(opts?: { sessionStorage?: StorageLike | null; localStorage?: StorageLike | null }) {
    this.session = opts?.sessionStorage !== undefined ? opts.sessionStorage : defaultSessionStorage();
    const local = opts?.localStorage !== undefined ? opts.localStorage : defaultLocalStorage();
    this.purgeLegacyLocalStorage(local);
  }

  /** token 永不进 localStorage；清掉任何历史遗留的同前缀键。 */
  private purgeLegacyLocalStorage(local: StorageLike | null): void {
    if (!local || typeof local.key !== 'function' || typeof local.length !== 'number') return;
    const doomed: string[] = [];
    for (let i = 0; i < local.length; i++) {
      const k = local.key(i);
      if (k && (k.startsWith(SESSION_PREFIX) || k === PENDING_KEY)) doomed.push(k);
    }
    for (const k of doomed) local.removeItem(k);
  }

  /**
   * 存 token。默认纯内存；rememberInSession 为 true（用户显式勾选）
   * 才写 sessionStorage。未勾选时同时清掉该键的 session 副本，
   * 避免旧勾选残留。
   */
  set(key: string, record: OAuthTokenRecord, opts?: { rememberInSession?: boolean }): TokenStorageMode {
    this.memory.set(key, record);
    if (opts?.rememberInSession && this.session) {
      this.session.setItem(SESSION_PREFIX + key, JSON.stringify(record));
      return 'session';
    }
    this.session?.removeItem(SESSION_PREFIX + key);
    return 'memory';
  }

  get(key: string): OAuthTokenRecord | null {
    const mem = this.memory.get(key);
    if (mem) return this.isExpired(mem) ? null : mem;
    // 刷新后内存为空：只有此前显式勾选过才会命中 sessionStorage。
    const raw = this.session?.getItem(SESSION_PREFIX + key);
    if (!raw) return null;
    try {
      const record = JSON.parse(raw) as OAuthTokenRecord;
      if (!record || typeof record.accessToken !== 'string' || !record.accessToken) return null;
      if (this.isExpired(record)) {
        this.clear(key);
        return null;
      }
      this.memory.set(key, record);
      return record;
    } catch {
      return null;
    }
  }

  mode(key: string): TokenStorageMode | null {
    if (!this.get(key)) return null;
    return this.session?.getItem(SESSION_PREFIX + key) ? 'session' : 'memory';
  }

  clear(key: string): void {
    this.memory.delete(key);
    this.session?.removeItem(SESSION_PREFIX + key);
  }

  private isExpired(record: OAuthTokenRecord): boolean {
    return typeof record.expiresAt === 'number' && record.expiresAt <= Date.now();
  }
}

/** 全局单例：页面内存即 token 的默认家。 */
export const oauthTokenVault = new OAuthTokenVault();

/* ---------- 远程 MCP 端点校验：仅 CORS + PKCE，stdio 需桌面端 ---------- */

export type EndpointValidation =
  | { ok: true; url: string }
  | { ok: false; error: string; desktopRequired?: boolean };

export function validateRemoteMcpEndpoint(raw: string): EndpointValidation {
  const value = (raw || '').trim();
  if (!value) return { ok: false, error: '请填写远程 MCP 服务地址（https://…）。' };
  // 形如命令行的 stdio 配置直接判桌面端，不给浏览器里硬凑的入口。
  if (/^(npx|uvx|node|python|python3|deno|bun)\b/.test(value) || value.includes('stdio')) {
    return {
      ok: false,
      desktopRequired: true,
      error: '这是本地 stdio MCP：需要在本机拉起子进程，浏览器做不到，请在桌面端添加。',
    };
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: '地址不是合法 URL，请填写完整的 https:// 地址。' };
  }
  const isLocalhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalhost)) {
    return {
      ok: false,
      error: '远程 MCP 只接受 https 地址（本机调试可用 http://localhost）；明文 http 会把 token 暴露在网络上。',
    };
  }
  if (url.username || url.password) {
    return { ok: false, error: '地址里不要内嵌账号密码；web 只走 OAuth PKCE 授权，不接受静态凭据。' };
  }
  return { ok: true, url: url.toString() };
}

export function validateMcpTransport(input: {
  transport?: string;
  command?: string;
  endpoint?: string;
}): EndpointValidation {
  if (input.transport === 'stdio' || (input.command && input.command.trim())) {
    return {
      ok: false,
      desktopRequired: true,
      error: '本地 stdio MCP 需桌面端运行（要拉起本机子进程），web 仅支持远程 MCP（CORS + PKCE）。',
    };
  }
  return validateRemoteMcpEndpoint(input.endpoint || '');
}

/** 自填代理警示：非空代理必须明示它能看到 token。 */
export function proxyTokenWarning(proxyUrl: string): string | null {
  if (!(proxyUrl || '').trim()) return null;
  return '你填写了自填代理：经它转发的请求（含 Authorization 头里的 OAuth token 与对话内容）代理方全部可见、可记录。只使用你自己信任的代理；不确定就清空代理、直连服务端（需服务端开启 CORS）。';
}

/* ---------- PKCE（S256 only） ---------- */

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
  method: 'S256';
}

export async function createPkcePair(opts?: {
  randomBytes?: (n: number) => Uint8Array;
  subtle?: Pick<SubtleCrypto, 'digest'>;
}): Promise<PkcePair> {
  const random =
    opts?.randomBytes ??
    ((n: number) => {
      const buf = new Uint8Array(n);
      crypto.getRandomValues(buf);
      return buf;
    });
  const subtle = opts?.subtle ?? crypto.subtle;
  const codeVerifier = base64UrlEncode(random(32));
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
  return { codeVerifier, codeChallenge: base64UrlEncode(new Uint8Array(digest)), method: 'S256' };
}

export function createOAuthState(randomBytes?: (n: number) => Uint8Array): string {
  const buf = randomBytes
    ? randomBytes(16)
    : (() => {
        const b = new Uint8Array(16);
        crypto.getRandomValues(b);
        return b;
      })();
  return base64UrlEncode(buf);
}

export interface AuthorizationRequest {
  authorizationEndpoint: string;
  clientId: string;
  redirectUri: string;
  scope?: string;
  resource?: string;
  state: string;
  codeChallenge: string;
}

export function buildAuthorizationUrl(req: AuthorizationRequest): string {
  const url = new URL(req.authorizationEndpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', req.clientId);
  url.searchParams.set('redirect_uri', req.redirectUri);
  url.searchParams.set('state', req.state);
  url.searchParams.set('code_challenge', req.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (req.scope) url.searchParams.set('scope', req.scope);
  if (req.resource) url.searchParams.set('resource', req.resource);
  return url.toString();
}

/* ---------- OAuth 发现（CORS 不通就诚实报错，不假装连上） ---------- */

export interface OAuthServerMetadata {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId?: string;
  scope?: string;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function fetchJson(fetchFn: FetchLike, url: string): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetchFn(url, { headers: { Accept: 'application/json' } });
  } catch {
    throw new Error(
      `无法读取 ${url}：多半是服务端未开启 CORS（浏览器拦截了跨域请求）。web 远程 MCP 仅支持 CORS + PKCE；请让服务方开启 CORS，或改用桌面端。`
    );
  }
  if (!res.ok) throw new Error(`读取 ${url} 失败（HTTP ${res.status}），服务端可能不支持 OAuth 发现。`);
  return (await res.json()) as Record<string, unknown>;
}

/**
 * 按 MCP OAuth 发现顺序：受保护资源元数据 → 授权服务器元数据。
 * 任一步 CORS 不通/缺字段都抛人话错误，绝不回退到静态密钥。
 */
export async function discoverOAuthMetadata(
  mcpEndpoint: string,
  fetchFn: FetchLike = (input, init) => fetch(input, init)
): Promise<OAuthServerMetadata> {
  const origin = new URL(mcpEndpoint).origin;
  const resource = await fetchJson(fetchFn, `${origin}/.well-known/oauth-protected-resource`);
  const servers = resource['authorization_servers'];
  const issuer = Array.isArray(servers) && typeof servers[0] === 'string' ? servers[0] : origin;
  const meta = await fetchJson(
    fetchFn,
    `${issuer.replace(/\/$/, '')}/.well-known/oauth-authorization-server`
  );
  const authorizationEndpoint = meta['authorization_endpoint'];
  const tokenEndpoint = meta['token_endpoint'];
  if (typeof authorizationEndpoint !== 'string' || typeof tokenEndpoint !== 'string') {
    throw new Error('授权服务器元数据缺少 authorization_endpoint / token_endpoint，无法走 PKCE 授权。');
  }
  const methods = meta['code_challenge_methods_supported'];
  if (Array.isArray(methods) && !methods.includes('S256')) {
    throw new Error('授权服务器不支持 PKCE S256（仅 plain 或不支持），web 不接受降级，请改用桌面端。');
  }
  const scopes = resource['scopes_supported'];
  return {
    authorizationEndpoint,
    tokenEndpoint,
    scope: Array.isArray(scopes) ? scopes.filter((s) => typeof s === 'string').join(' ') : undefined,
  };
}

export async function exchangeCodeForToken(
  input: {
    tokenEndpoint: string;
    code: string;
    codeVerifier: string;
    clientId: string;
    redirectUri: string;
    resource?: string;
  },
  fetchFn: FetchLike = (inputUrl, init) => fetch(inputUrl, init)
): Promise<OAuthTokenRecord> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    code_verifier: input.codeVerifier,
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
  });
  if (input.resource) body.set('resource', input.resource);
  let res: Response;
  try {
    res = await fetchFn(input.tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });
  } catch {
    throw new Error('换取 token 时请求被浏览器拦截（多半是 token 端点未开启 CORS）；web 仅支持 CORS + PKCE，请改用桌面端或让服务方开启 CORS。');
  }
  if (!res.ok) throw new Error(`换取 token 失败（HTTP ${res.status}），请重新授权。`);
  const data = (await res.json()) as Record<string, unknown>;
  if (typeof data['access_token'] !== 'string' || !data['access_token']) {
    throw new Error('token 端点未返回 access_token，授权未完成。');
  }
  const expiresIn = typeof data['expires_in'] === 'number' ? data['expires_in'] : undefined;
  return {
    accessToken: data['access_token'],
    refreshToken: typeof data['refresh_token'] === 'string' ? data['refresh_token'] : undefined,
    tokenType: typeof data['token_type'] === 'string' ? data['token_type'] : undefined,
    scope: typeof data['scope'] === 'string' ? data['scope'] : undefined,
    expiresAt: expiresIn ? Date.now() + expiresIn * 1000 : undefined,
  };
}

/* ---------- 待完成授权事务（跨重定向暂存，非 token 本身） ---------- */

export interface PendingOAuth {
  endpoint: string;
  tokenEndpoint: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeVerifier: string;
  rememberInSession: boolean;
}

/**
 * PKCE verifier 必须跨授权重定向存活，只能暂存 sessionStorage
 * （同标签页、关页清除），换 token 后立即删除。它不是 token，
 * 但同样不进 localStorage。
 */
export function savePendingOAuth(pending: PendingOAuth, session?: StorageLike | null): void {
  (session ?? defaultSessionStorage())?.setItem(PENDING_KEY, JSON.stringify(pending));
}

export function loadPendingOAuth(session?: StorageLike | null): PendingOAuth | null {
  const raw = (session ?? defaultSessionStorage())?.getItem(PENDING_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PendingOAuth;
    return parsed && parsed.state && parsed.codeVerifier ? parsed : null;
  } catch {
    return null;
  }
}

export function clearPendingOAuth(session?: StorageLike | null): void {
  (session ?? defaultSessionStorage())?.removeItem(PENDING_KEY);
}
