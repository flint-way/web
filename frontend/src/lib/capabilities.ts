/**
 * web 能力清单（诚实降级，阶段 2）。
 *
 * web 是纯浏览器 wasm 形态：做不到的事明确标「需桌面端」，
 * 有条件能做的写清条件（CORS / PKCE / 自填代理），不假装全支持。
 * 设置页「能力清单」与远程 MCP 区块共用这一份数据，不要在
 * 组件里再抄一份功能列表。
 */

export type CapabilityAvailability = 'web' | 'conditional' | 'desktop';

export interface WebCapability {
  id: string;
  name: string;
  availability: CapabilityAvailability;
  /** 一句话说明：web 能做到什么程度 / 条件是什么 / 为何需桌面端。 */
  note: string;
}

export const AVAILABILITY_LABEL: Record<CapabilityAvailability, string> = {
  web: 'web 可用',
  conditional: '有条件可用',
  desktop: '需桌面端',
};

export const WEB_CAPABILITIES: WebCapability[] = [
  // ---- web 可用 ----
  {
    id: 'chat-approval',
    name: '对话、审批与反问',
    availability: 'web',
    note: '审批卡、排队/打断、步骤树、错误卡走 presenter 投影；刷新后待处理审批收口为取消，不假装仍可批准。',
  },
  {
    id: 'knowledge-rag',
    name: '本地知识库检索',
    availability: 'web',
    note: '文档与索引只存浏览器 IndexedDB；远端 Embeddings 需服务端开启 CORS，否则自动降级本地 TF-IDF。',
  },
  {
    id: 'web-readonly-tools',
    name: '只读联网工具（搜索/抓取正文）',
    availability: 'web',
    note: '零破坏面只读工具集；目标站点不允许跨域时需自填代理（见下方代理警示）。',
  },

  // ---- 有条件可用 ----
  {
    id: 'remote-mcp',
    name: '远程 MCP（Streamable HTTP）',
    availability: 'conditional',
    note: '仅支持服务端开启 CORS 且走 OAuth 2.1 PKCE（S256）的远程 MCP；不支持静态密钥直填、不支持 plain 挑战。token 默认只放内存。',
  },
  {
    id: 'model-direct',
    name: '模型 API 直连',
    availability: 'conditional',
    note: '浏览器直连需模型服务端开启 CORS（如本地 Ollama 设 OLLAMA_ORIGINS=*）；无 CORS 时只能经你自填的代理转发。',
  },
  {
    id: 'cors-proxy',
    name: '自填 CORS 代理',
    availability: 'conditional',
    note: '代理会看到经它转发的全部请求，包括 Authorization 头里的 token 与对话内容；只填你自己信任的代理。',
  },

  // ---- 需桌面端 ----
  {
    id: 'cron-automation',
    name: '定时任务 / cron 自动化',
    availability: 'desktop',
    note: '页面关闭即停，浏览器里没有常驻调度器；定时运行、事件触发与运行历史需桌面端常驻。',
  },
  {
    id: 'local-stdio-mcp',
    name: '本地 stdio MCP',
    availability: 'desktop',
    note: 'stdio MCP 要在本机拉起子进程，浏览器沙箱做不到；本地 MCP 服务请在桌面端添加。',
  },
  {
    id: 'local-file-command',
    name: '本地文件 / 命令类工具',
    availability: 'desktop',
    note: '浏览器沙箱内不可用；相关审批即使批准也无法在 web 执行，需桌面端。',
  },
  {
    id: 'proactive-wakeup',
    name: '后台主动唤醒与推送',
    availability: 'desktop',
    note: '关掉页面后无后台进程；晨报、提醒推送与审批超时处理需桌面端常驻。',
  },
  {
    id: 'credential-keychain',
    name: '系统钥匙串凭据保管',
    availability: 'desktop',
    note: 'web 无 DPAPI/Keychain；OAuth token 默认纯内存、刷新即丢，勾选后才进 sessionStorage（同源脚本可读）。',
  },
  {
    id: 'cross-device-history',
    name: '跨设备历史与完整审批参数',
    availability: 'desktop',
    note: '快照与历史只存本浏览器，清缓存即丢；跨设备同步与历史审批完整参数需桌面端。',
  },
];

export function capabilitiesByAvailability(
  availability: CapabilityAvailability
): WebCapability[] {
  return WEB_CAPABILITIES.filter((c) => c.availability === availability);
}

export function capabilityById(id: string): WebCapability | undefined {
  return WEB_CAPABILITIES.find((c) => c.id === id);
}
