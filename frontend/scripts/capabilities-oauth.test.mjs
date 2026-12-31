// web 诚实降级 + token 纯内存测试：
// node --test scripts/capabilities-oauth.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WEB_CAPABILITIES,
  capabilitiesByAvailability,
  capabilityById,
} from '../src/lib/capabilities.ts';
import {
  OAuthTokenVault,
  buildAuthorizationUrl,
  createPkcePair,
  discoverOAuthMetadata,
  exchangeCodeForToken,
  proxyTokenWarning,
  validateMcpTransport,
  validateRemoteMcpEndpoint,
} from '../src/lib/oauthToken.ts';

function fakeStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
}

test('能力清单：cron 与本地 stdio 标需桌面端，远程 MCP 有条件', () => {
  assert.equal(capabilityById('cron-automation').availability, 'desktop');
  assert.equal(capabilityById('local-stdio-mcp').availability, 'desktop');
  assert.equal(capabilityById('remote-mcp').availability, 'conditional');
  assert.match(capabilityById('remote-mcp').note, /CORS/);
  assert.match(capabilityById('remote-mcp').note, /PKCE/);
  const ids = new Set(WEB_CAPABILITIES.map((c) => c.id));
  assert.equal(ids.size, WEB_CAPABILITIES.length);
  assert.ok(capabilitiesByAvailability('desktop').length >= 4);
});

test('token 默认纯内存：不写 session/local，刷新（新 vault）即丢', () => {
  const session = fakeStorage();
  const local = fakeStorage();
  const vault = new OAuthTokenVault({ sessionStorage: session, localStorage: local });
  const mode = vault.set('https://mcp.example.com/mcp', { accessToken: 'tok-1' });
  assert.equal(mode, 'memory');
  assert.equal(session.map.size, 0);
  assert.equal(local.map.size, 0);
  assert.equal(vault.get('https://mcp.example.com/mcp').accessToken, 'tok-1');
  const afterRefresh = new OAuthTokenVault({ sessionStorage: session, localStorage: local });
  assert.equal(afterRefresh.get('https://mcp.example.com/mcp'), null);
});

test('sessionStorage 仅显式勾选；取消勾选清掉 session 副本；永不落 local', () => {
  const session = fakeStorage();
  const local = fakeStorage();
  const vault = new OAuthTokenVault({ sessionStorage: session, localStorage: local });
  const mode = vault.set(
    'https://mcp.example.com/mcp',
    { accessToken: 'tok-2' },
    { rememberInSession: true }
  );
  assert.equal(mode, 'session');
  assert.equal(session.map.size, 1);
  assert.equal(local.map.size, 0);
  const afterRefresh = new OAuthTokenVault({ sessionStorage: session, localStorage: local });
  assert.equal(afterRefresh.get('https://mcp.example.com/mcp').accessToken, 'tok-2');
  assert.equal(afterRefresh.mode('https://mcp.example.com/mcp'), 'session');
  vault.set('https://mcp.example.com/mcp', { accessToken: 'tok-3' });
  assert.equal(session.map.size, 0);
  vault.clear('https://mcp.example.com/mcp');
  assert.equal(vault.get('https://mcp.example.com/mcp'), null);
});

test('启动清掉 localStorage 历史遗留 token 键', () => {
  const local = fakeStorage();
  local.setItem('flintway_oauth_token:https://x.example.com', '{"accessToken":"old"}');
  local.setItem('flintway_theme', 'dark');
  new OAuthTokenVault({ sessionStorage: fakeStorage(), localStorage: local });
  assert.equal(local.getItem('flintway_oauth_token:https://x.example.com'), null);
  assert.equal(local.getItem('flintway_theme'), 'dark');
});

test('过期 token 不返回', () => {
  const vault = new OAuthTokenVault({ sessionStorage: fakeStorage(), localStorage: fakeStorage() });
  vault.set('k', { accessToken: 'tok', expiresAt: Date.now() - 1000 });
  assert.equal(vault.get('k'), null);
});

test('端点校验：stdio/命令判桌面端，明文 http 与内嵌凭据拒绝', () => {
  assert.equal(validateRemoteMcpEndpoint('https://mcp.example.com/mcp').ok, true);
  assert.equal(validateRemoteMcpEndpoint('http://localhost:8080/mcp').ok, true);
  const stdio = validateRemoteMcpEndpoint('npx -y @modelcontextprotocol/server-filesystem');
  assert.equal(stdio.ok, false);
  assert.equal(stdio.desktopRequired, true);
  assert.equal(validateMcpTransport({ transport: 'stdio', command: 'node server.js' }).desktopRequired, true);
  assert.equal(validateRemoteMcpEndpoint('http://mcp.example.com/mcp').ok, false);
  assert.equal(validateRemoteMcpEndpoint('https://user:pass@mcp.example.com/mcp').ok, false);
  assert.equal(validateRemoteMcpEndpoint('').ok, false);
});

test('自填代理警示：非空才警示且明说代理可见 token', () => {
  assert.equal(proxyTokenWarning(''), null);
  assert.equal(proxyTokenWarning('  '), null);
  assert.match(proxyTokenWarning('https://proxy.example.com/?url='), /token/);
  assert.match(proxyTokenWarning('https://proxy.example.com/?url='), /可见/);
});

test('PKCE S256 计算 + 授权 URL 不含 plain', async () => {
  // createPkcePair 对随机字节做 base64url；用固定字节验证 S256 计算路径
  const pair = await createPkcePair({ randomBytes: () => new Uint8Array(32).fill(7) });
  assert.equal(pair.method, 'S256');
  assert.match(pair.codeVerifier, /^[A-Za-z0-9_-]+$/);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pair.codeVerifier));
  const expected = Buffer.from(digest).toString('base64url');
  assert.equal(pair.codeChallenge, expected);
  const url = buildAuthorizationUrl({
    authorizationEndpoint: 'https://auth.example.com/authorize',
    clientId: 'web-client',
    redirectUri: 'https://app.example.com/',
    state: 'st',
    codeChallenge: pair.codeChallenge,
    resource: 'https://mcp.example.com/mcp',
  });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(parsed.searchParams.get('response_type'), 'code');
  assert.ok(!url.includes('plain'));
});

test('发现：CORS 拦截诚实报错；不支持 S256 拒绝降级', async () => {
  await assert.rejects(
    discoverOAuthMetadata('https://mcp.example.com/mcp', async () => {
      throw new TypeError('Failed to fetch');
    }),
    /CORS/
  );
  const fetchFn = async (url) => ({
    ok: true,
    status: 200,
    json: async () =>
      url.includes('oauth-protected-resource')
        ? { authorization_servers: ['https://auth.example.com'] }
        : {
            authorization_endpoint: 'https://auth.example.com/authorize',
            token_endpoint: 'https://auth.example.com/token',
            code_challenge_methods_supported: ['plain'],
          },
  });
  await assert.rejects(discoverOAuthMetadata('https://mcp.example.com/mcp', fetchFn), /S256/);
});

test('换 token：带 code_verifier，CORS 失败人话报错', async () => {
  let sentBody = '';
  const record = await exchangeCodeForToken(
    {
      tokenEndpoint: 'https://auth.example.com/token',
      code: 'code-1',
      codeVerifier: 'verifier-1',
      clientId: 'web-client',
      redirectUri: 'https://app.example.com/',
    },
    async (_url, init) => {
      sentBody = init.body;
      return {
        ok: true,
        status: 200,
        json: async () => ({ access_token: 'tok-9', token_type: 'Bearer', expires_in: 3600 }),
      };
    }
  );
  assert.equal(record.accessToken, 'tok-9');
  assert.match(sentBody, /code_verifier=verifier-1/);
  assert.ok(record.expiresAt > Date.now());
  await assert.rejects(
    exchangeCodeForToken(
      {
        tokenEndpoint: 'https://auth.example.com/token',
        code: 'c',
        codeVerifier: 'v',
        clientId: 'web-client',
        redirectUri: 'https://app.example.com/',
      },
      async () => {
        throw new TypeError('Failed to fetch');
      }
    ),
    /CORS/
  );
});
