import { buildSessionMarkdown } from '@flint-way/utils';
import { wasmBridge, type ChatStreamRequest, type ChatStreamResult } from './wasmBridge';
import type {
  Attachment,
  BackgroundTask,
  CacheStats,
  CheckpointItem,
  CommitOutcome,
  DiffFile,
  DryRunState,
  ExperienceItem,
  FSNode,
  InterviewResponse,
  KnowledgeListResponse,
  KnowledgeSearchHit,
  MetaResponse,
  MetricsData,
  ModelGroup,
  ModelHealthItem,
  ModelsResponse,
  PermissionMode,
  ProactiveMessageData,
  RAGStatus,
  ReplayDiff,
  ReplayOptions,
  ReplayResult,
  ReplaySummary,
  SessionItem,
  ToolDef,
  VerifyState,
  ViewMessage,
  WebRuntimeSettings,
  WorkspaceBrowseData,
  WorkspaceProject,
} from './types';

interface UploadedByteFile {
  name: string;
  mime: string;
  bytesBase64: string;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const sub = bytes.subarray(i, i + CHUNK_SIZE);
    parts.push(String.fromCharCode(...sub));
  }
  return btoa(parts.join(''));
}

async function encodeFilesForWasm(files: File[]): Promise<UploadedByteFile[]> {
  return Promise.all(
    files.map(async (f) => {
      const buf = await f.arrayBuffer();
      return {
        name: f.name,
        mime: f.type || '',
        bytesBase64: uint8ToBase64(new Uint8Array(buf)),
      };
    })
  );
}

const UNSUPPORTED_WEB_MSG = '当前运行在纯浏览器 Wasm 模式，不支持此桌面/本地服务端能力';

/**
 * 交互兼容接口（interview / proactive / chat stop）以浏览器 wasm 为主形态，
 * 经 wasmBridge.call 走 wasm RPC；仅当 wasm 不可用（加载/init 失败、旧版
 * wasm 无此 RPC）时回退同源 HTTP 后端（server 形态兼容）。
 * wasm 已就绪时的业务错误（如访谈不存在）不回退，避免在另一形态重复副作用。
 * 回退的 HTTP 在纯静态部署时 /api/* 可能 404 或回退到 index.html，
 * 这里统一抛错，由调用方优雅降级（toast + 回退普通聊天），绝不白屏。
 */
function isWasmUnavailable(err: unknown): boolean {
  if (wasmBridge.getStatus().status === 'error') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /未知的 RPC 方法|尚未初始化|Wasm 运行时未就绪/.test(msg);
}

async function wasmOrHttp<T>(wasmFn: () => Promise<T>, httpFn: () => Promise<T>): Promise<T> {
  try {
    return await wasmFn();
  } catch (e) {
    if (isWasmUnavailable(e)) return httpFn();
    throw e;
  }
}
async function httpJSON<T>(path: string, init?: RequestInit, timeoutMs = 60_000): Promise<T> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(path, {
      ...init,
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    });
    const text = await resp.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new Error(`接口 ${path} 返回了非 JSON 内容（HTTP ${resp.status}），后端可能未部署`);
    }
    if (!resp.ok) {
      const msg =
        data && typeof data === 'object' && 'error' in data
          ? String((data as { error?: unknown }).error || '')
          : '';
      throw new Error(msg || `接口 ${path} 请求失败（HTTP ${resp.status}）`);
    }
    return data as T;
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw new Error(`接口 ${path} 请求超时`);
    }
    throw e;
  } finally {
    window.clearTimeout(timer);
  }
}

function normalizeProactive(raw: {
  id?: string;
  title?: string;
  body?: string;
  at?: number;
}): ProactiveMessageData {
  const atRaw = Number(raw.at || 0);
  return {
    id: String(raw.id || `proactive_${atRaw}_${raw.title || ''}`),
    title: String(raw.title || '主动消息'),
    body: String(raw.body || ''),
    // 后端 at 为 unix 秒时归一化到毫秒；已是毫秒则原样保留
    at: atRaw > 0 && atRaw < 1e12 ? atRaw * 1000 : atRaw || Date.now(),
  };
}

export const api = {
  // Active Wasm-backed APIs
  getMeta: () => wasmBridge.call<MetaResponse>('meta.get'),
  getTools: () => wasmBridge.call<{ tools: ToolDef[] }>('tools.list'),
  getMetrics: () => wasmBridge.call<MetricsData>('metrics.get'),
  getWebSettings: () => wasmBridge.call<WebRuntimeSettings>('settings.get'),
  setWebSettings: (settings: WebRuntimeSettings) =>
    wasmBridge.call<WebRuntimeSettings>('settings.set', settings),

  // Knowledge (RAG)
  listKnowledge: () => wasmBridge.call<KnowledgeListResponse>('knowledge.list'),
  uploadKnowledgeFiles: async (files: File[]): Promise<KnowledgeListResponse> => {
    const encoded = await encodeFilesForWasm(files);
    return wasmBridge.call<KnowledgeListResponse>('knowledge.upload', { files: encoded });
  },
  addKnowledgeText: (name: string, text: string) =>
    wasmBridge.call<KnowledgeListResponse>('knowledge.addText', { name, text }),
  deleteKnowledgeDoc: (id: string) =>
    wasmBridge.call<KnowledgeListResponse & { ok: boolean }>('knowledge.delete', { id }),
  searchKnowledge: (query: string, top_k = 5) =>
    wasmBridge.call<{ results: KnowledgeSearchHit[] }>('knowledge.search', { query, top_k }),

  // Prompt
  getPrompt: () => wasmBridge.call<{ prompt: string }>('prompt.get'),
  setPrompt: (prompt: string) =>
    wasmBridge.call<{ ok: boolean; prompt?: string }>('prompt.set', { prompt }),

  // Models
  getModels: () => wasmBridge.call<ModelsResponse>('models.get'),
  setModel: (model: string) => wasmBridge.call<ModelsResponse>('models.set', { model }),
  addModel: (model: string, base_url?: string, api_key?: string) =>
    wasmBridge.call<ModelsResponse>('models.add', { model, base_url, api_key }),
  removeModel: (model: string) => wasmBridge.call<ModelsResponse>('models.remove', { model }),
  getRemoteModels: () =>
    wasmBridge.call<{
      models: Array<string | { id: string; name?: string; owned_by?: string }>;
      persistent?: boolean;
    }>('models.remote'),
  syncModels: () => wasmBridge.call<ModelsResponse>('models.sync'),
  enableModelStore: () => wasmBridge.call<ModelsResponse>('models.store'),
  fetchModelsFrom: (base_url: string, api_key: string) =>
    wasmBridge.call<{
      models: Array<string | { id: string; name?: string; owned_by?: string }>;
    }>('models.fetch', { base_url, api_key }),
  upsertModelGroup: (group: {
    id?: string;
    name: string;
    base_url: string;
    api_key?: string;
    models: string[];
  }) =>
    wasmBridge.call<ModelsResponse & { ok: boolean; group: ModelGroup }>(
      'models.groups.upsert',
      group
    ),
  deleteModelGroup: (id: string) =>
    wasmBridge.call<ModelsResponse & { ok: boolean }>('models.groups.delete', { id }),
  fetchModelGroup: (id: string) =>
    wasmBridge.call<{ ok: boolean; models: string[]; count: number }>('models.groups.fetch', {
      id,
    }),

  // Sessions
  listSessions: () =>
    wasmBridge.call<{ sessions: SessionItem[]; current: string }>('sessions.list'),
  getSessionMessages: (id: string) =>
    wasmBridge.call<{ messages: ViewMessage[]; context_tokens?: number }>('sessions.messages', {
      id,
    }),
  createSession: (title: string) =>
    wasmBridge.call<{ id: string; title: string }>('sessions.create', { title }),
  switchSession: (id: string) =>
    wasmBridge.call<{ ok: boolean; id?: string }>('sessions.switch', { id }),
  renameSession: (id: string, title: string) =>
    wasmBridge.call<{ ok: boolean }>('sessions.rename', { id, title }),
  archiveSession: (id: string, archived: boolean) =>
    wasmBridge.call<{ ok: boolean }>('sessions.archive', { id, archived }),
  deleteSession: (id: string) =>
    wasmBridge.call<{ ok: boolean }>('sessions.delete', { id }),
  rollbackSession: (turnIndex: number) =>
    wasmBridge.call<{ ok?: boolean; content?: string; messages?: ViewMessage[] }>(
      'sessions.rollback',
      { turn_index: turnIndex }
    ),
  exportSessionMarkdown: async (id: string): Promise<string> => {
    const res = await wasmBridge.call<{ messages: ViewMessage[] }>('sessions.messages', { id });
    return buildSessionMarkdown(id, res.messages || []);
  },

  // Chat & HITL
  streamChat: (
    req: ChatStreamRequest,
    onEvent: (eventName: string, dataJSON: string) => void
  ): Promise<ChatStreamResult> => wasmBridge.startChatStream(req, onEvent),
  stopChatStream: (sessionId?: string) =>
    wasmBridge.call<{ ok: boolean; stopped?: boolean; session_id?: string }>('chat.stop', {
      session_id: sessionId || undefined,
    }),
  queueSteer: (message: string, attachments: Attachment[], sessionId?: string) =>
    wasmBridge.call<{ queued: number; steered?: boolean }>('chat.queueSteer', {
      session_id: sessionId || undefined,
      message,
      attachments,
      mode: 'steer',
    }),
  clearQueue: (sessionId?: string) =>
    wasmBridge.call<{ queued: number }>('chat.clearQueue', {
      session_id: sessionId || undefined,
    }),
  submitAskUser: (ask_id: string, answers: Record<string, string>) =>
    wasmBridge.call<{ ok: boolean }>('chat.submitAskUser', { ask_id, answers }),

  // 停止生成（wasm chat.stop；与 stopChatStream 同 RPC 并行调用无害、幂等）
  stopChat: (sessionId?: string) =>
    wasmOrHttp(
      () =>
        wasmBridge.call<{ ok: boolean; stopped?: boolean; session_id?: string }>('chat.stop', {
          session_id: sessionId || undefined,
        }),
      () =>
        httpJSON<{ ok: boolean; stopped?: boolean }>(
          '/api/chat/stop',
          { method: 'POST', body: JSON.stringify({ session_id: sessionId || undefined }) },
          10_000
        )
    ),

  // 反问式需求摸底（interview，wasm RPC 为主、HTTP 回退）
  interviewStart: (goal: string, sessionId?: string) =>
    wasmOrHttp(
      () =>
        wasmBridge.call<InterviewResponse>('chat.interviewStart', {
          goal,
          session_id: sessionId || undefined,
        }),
      () =>
        httpJSON<InterviewResponse>('/api/interview/start', {
          method: 'POST',
          body: JSON.stringify({ goal, session_id: sessionId || undefined }),
        })
    ),
  interviewAnswer: (interviewId: string, value: string) =>
    wasmOrHttp(
      () =>
        wasmBridge.call<InterviewResponse>('chat.interviewAnswer', {
          interview_id: interviewId,
          value,
        }),
      () =>
        httpJSON<InterviewResponse>('/api/interview/answer', {
          method: 'POST',
          body: JSON.stringify({ interview_id: interviewId, value }),
        })
    ),
  interviewJustDoIt: (interviewId: string) =>
    wasmOrHttp(
      () =>
        wasmBridge.call<InterviewResponse>('chat.interviewJustDoIt', {
          interview_id: interviewId,
        }),
      () =>
        httpJSON<InterviewResponse>('/api/interview/just-do-it', {
          method: 'POST',
          body: JSON.stringify({ interview_id: interviewId }),
        })
    ),
  interviewConfirmPlan: (interviewId: string, approved: boolean, feedback?: string) =>
    wasmOrHttp(
      () =>
        wasmBridge.call<InterviewResponse>('chat.interviewConfirmPlan', {
          interview_id: interviewId,
          approved,
          feedback: feedback || undefined,
        }),
      () =>
        httpJSON<InterviewResponse>('/api/interview/confirm-plan', {
          method: 'POST',
          body: JSON.stringify({
            interview_id: interviewId,
            approved,
            feedback: feedback || undefined,
          }),
        })
    ),

  // 主动唤醒：补投历史消息（since 为 unix 秒，wasm proactive.messages 为主、HTTP 回退）
  listProactiveMessages: async (sinceUnixSec: number): Promise<ProactiveMessageData[]> => {
    const since = Math.max(0, Math.floor(sinceUnixSec));
    const data = await wasmOrHttp(
      () =>
        wasmBridge.call<{ messages?: Array<Record<string, unknown>> }>('proactive.messages', {
          since,
        }),
      () =>
        httpJSON<{ messages?: Array<Record<string, unknown>> }>(
          `/api/proactive/messages?since=${since}`,
          undefined,
          10_000
        )
    );
    return (data.messages || []).map((m) => normalizeProactive(m));
  },
  /**
   * 主动唤醒实时订阅：wasm subscribeProactive 为主；wasm 加载失败（server 形态）
   * 时改走 /api/native/events SSE，wasm 恢复就绪后停 SSE，择一生效防重复
   * （另有调用方按 id 去重兜底）。返回退订函数。
   */
  subscribeProactiveMessages: (cb: (msg: ProactiveMessageData) => void): (() => void) => {
    let closed = false;
    let es: EventSource | null = null;
    let retryTimer = 0;
    let retries = 0;
    const stopSSE = () => {
      window.clearTimeout(retryTimer);
      es?.close();
      es = null;
    };
    const connectSSE = () => {
      if (closed || es || typeof EventSource === 'undefined') return;
      es = new EventSource('/api/native/events');
      es.addEventListener('proactive_message', (ev) => {
        try {
          cb(normalizeProactive(JSON.parse((ev as MessageEvent).data)));
        } catch {
          // 忽略无法解析的事件载荷
        }
      });
      es.onopen = () => {
        retries = 0;
      };
      es.onerror = () => {
        es?.close();
        es = null;
        // 有限次重试后放弃，下次打开页面靠补投兜底，避免静态部署下无限重连刷请求
        if (!closed && retries < 3) {
          retries += 1;
          retryTimer = window.setTimeout(connectSSE, retries * 10_000);
        }
      };
    };
    const unsubWasm = wasmBridge.subscribeProactive((eventName, dataJSON) => {
      if (eventName !== 'proactive_message') return;
      try {
        cb(normalizeProactive(JSON.parse(dataJSON)));
      } catch {
        // 忽略无法解析的事件载荷
      }
    });
    const unsubStatus = wasmBridge.subscribeStatus((snap) => {
      if (snap.status === 'error') connectSSE();
      else if (snap.status === 'ready') stopSSE();
    });
    // 主动确保 wasm 形态判定有结果（就绪走订阅、失败走 SSE），不悬空等待
    void wasmBridge.ready().catch(() => {});
    return () => {
      closed = true;
      unsubWasm();
      unsubStatus();
      stopSSE();
    };
  },
  /** 归一化 proactive_message 事件载荷（供 store 复用同一套字段处理）。 */
  normalizeProactiveMessage: normalizeProactive,
  uploadFiles: async (files: File[]): Promise<{ files: Attachment[] }> => {
    const encoded = await encodeFilesForWasm(files);
    return wasmBridge.call<{ files: Attachment[] }>('upload.process', { files: encoded });
  },

  // Retired / Local No-Op Endpoints (zero network calls)
  getRagStatus: async (): Promise<RAGStatus> => {
    const kb = await wasmBridge.call<KnowledgeListResponse>('knowledge.list');
    return {
      enable: kb.total_docs > 0,
      dir: '',
      chunks: kb.total_chunks || 0,
    };
  },
  setRagDir: async (_dir: string): Promise<RAGStatus> => ({
    enable: false,
    dir: '',
    chunks: 0,
  }),
  setPermissions: async (_body: {
    mode?: PermissionMode;
    clear_session_allowed?: boolean;
    grant_fast_l1?: boolean;
  }): Promise<{
    mode: PermissionMode;
    fast_l1_granted?: boolean;
    session_allowed?: string[];
  }> => ({
    mode: 'readonly',
    fast_l1_granted: false,
    session_allowed: [],
  }),
  // 工具审批 / 规划审批回执（wasm RPC，参数与后端 chat.submitConfirm /
  // chat.submitPlanApprove 对齐；审批请求只存在于 wasm 运行内，无 HTTP 回退）
  submitConfirm: (payload: {
    confirm_id: string;
    approved: boolean;
    reason?: string;
    always_allow?: boolean;
    fast_allow?: boolean;
  }): Promise<{
    ok?: boolean;
    session_allowed?: string[];
    fast_l1_granted?: boolean;
    fast_l1_applied?: boolean;
  }> =>
    wasmBridge.call('chat.submitConfirm', {
      confirm_id: payload.confirm_id,
      approved: payload.approved,
      reason: payload.reason || undefined,
      always_allow: payload.always_allow || undefined,
      fast_allow: payload.fast_allow || undefined,
    }),
  submitPlanApproval: (
    plan_id: string,
    approved: boolean,
    feedback: string
  ): Promise<{ ok: boolean }> =>
    wasmBridge.call('chat.submitPlanApprove', {
      plan_id,
      approved,
      feedback: feedback || undefined,
    }),

  // Retired FS & Workspace
  getFSTree: async (_path = '.', _depth = 2): Promise<{ nodes: FSNode[] }> => ({ nodes: [] }),
  getFSFiles: async (): Promise<{ files: string[] }> => ({ files: [] }),
  readFSFile: async (path: string): Promise<{ path: string; content: string }> => ({
    path,
    content: '',
  }),
  getFSDiff: async (): Promise<{ files: DiffFile[]; diff?: string }> => ({ files: [] }),
  getProjects: async (): Promise<{ projects: WorkspaceProject[]; current?: string }> => ({
    projects: [],
    current: '',
  }),
  browseWorkspace: async (path?: string): Promise<WorkspaceBrowseData> => ({
    ok: false,
    path: path || '',
    error: UNSUPPORTED_WEB_MSG,
  }),
  changeWorkspace: async (
    path: string
  ): Promise<{ ok: boolean; path?: string; error?: string }> => ({
    ok: false,
    path,
    error: UNSUPPORTED_WEB_MSG,
  }),
  removeWorkspace: async (
    _path: string
  ): Promise<{ ok: boolean; projects?: WorkspaceProject[]; error?: string }> => ({
    ok: false,
    projects: [],
    error: UNSUPPORTED_WEB_MSG,
  }),

  // Retired Native Bridge
  nativePing: async (): Promise<boolean> => false,
  nativeCall: async (
    _action: string,
    _args?: Record<string, unknown>
  ): Promise<{ ok: boolean; error?: string; [key: string]: unknown }> => ({
    ok: false,
    error: UNSUPPORTED_WEB_MSG,
  }),

  // Retired Checkpoints / DryRun / Verify / Replay / Experiences / Tasks / Cache / Health / Exec
  listCheckpoints: async (): Promise<{ checkpoints: CheckpointItem[] }> => ({ checkpoints: [] }),
  saveCheckpoint: async (label: string): Promise<CheckpointItem> => ({
    id: '',
    label,
  }),
  restoreCheckpoint: async (id: string): Promise<CheckpointItem> => ({ id }),
  forkCheckpoint: async (_id: string, _title?: string): Promise<{ session_id: string }> => ({
    session_id: '',
  }),
  getDryRun: async (): Promise<DryRunState> => ({ enabled: false, staged: [] }),
  setDryRun: async (_enabled: boolean): Promise<DryRunState> => ({ enabled: false, staged: [] }),
  commitDryRun: async (): Promise<CommitOutcome> => ({
    results: [],
    rolled_back: false,
  }),
  discardDryRun: async (): Promise<{ discarded: number }> => ({ discarded: 0 }),
  getVerify: async (): Promise<VerifyState> => ({ configured: false, verifier: '' }),
  reloadVerify: async (): Promise<VerifyState> => ({ configured: false, verifier: '' }),
  listReplays: async (): Promise<{ runs: string[]; replays: ReplaySummary[] }> => ({
    runs: [],
    replays: [],
  }),
  runReplay: async (payload: ReplayOptions & { run_id: string }): Promise<ReplayResult> => ({
    replay_id: '',
    origin_run: payload.run_id,
    model: payload.model || '',
    steps: 0,
    tokens: 0,
    cost_usd: 0,
    duration_ms: 0,
    stop_reason: 'unsupported',
    error: UNSUPPORTED_WEB_MSG,
  }),
  getReplay: async (id: string): Promise<ReplayResult> => ({
    replay_id: id,
    origin_run: '',
    model: '',
    steps: 0,
    tokens: 0,
    cost_usd: 0,
    duration_ms: 0,
    stop_reason: 'unsupported',
    error: UNSUPPORTED_WEB_MSG,
  }),
  compareReplay: async (
    payload: ReplayOptions & { run_id: string }
  ): Promise<{ base: ReplayResult; variant: ReplayResult; diff: ReplayDiff }> => {
    const empty: ReplayResult = {
      replay_id: '',
      origin_run: payload.run_id,
      model: payload.model || '',
      steps: 0,
      tokens: 0,
      cost_usd: 0,
      duration_ms: 0,
      stop_reason: 'unsupported',
      error: UNSUPPORTED_WEB_MSG,
    };
    return {
      base: empty,
      variant: empty,
      diff: {
        a: '',
        b: '',
        diverge_step: 0,
        same_files: true,
        cost_delta: 0,
        tokens_delta: 0,
        steps_delta: 0,
        same_stop_reason: true,
        answer_similarity: 1,
      },
    };
  },
  diffReplay: async (a: string, b?: string): Promise<ReplayDiff> => ({
    a,
    b: b || '',
    diverge_step: 0,
    same_files: true,
    cost_delta: 0,
    tokens_delta: 0,
    steps_delta: 0,
    same_stop_reason: true,
    answer_similarity: 1,
  }),
  listExperiences: async (_q = ''): Promise<{ experiences: ExperienceItem[] }> => ({
    experiences: [],
  }),
  addExperience: async (payload: {
    title: string;
    content: string;
    scope?: string;
    tags?: string[];
  }): Promise<ExperienceItem> => ({
    id: '',
    title: payload.title,
    content: payload.content,
    scope: payload.scope,
    tags: payload.tags,
  }),
  deleteExperience: async (_id: string): Promise<{ deleted: boolean }> => ({ deleted: false }),
  listTasks: async (): Promise<{ tasks: BackgroundTask[] }> => ({ tasks: [] }),
  getTaskStatus: async (id: string): Promise<{ task: BackgroundTask; log: string }> => ({
    task: { id, status: 'unsupported' },
    log: '',
  }),
  killTask: async (id: string): Promise<{ killed: string }> => ({ killed: id }),
  getCacheStats: async (): Promise<CacheStats> => ({ entries: 0, size: 0, hits: 0, misses: 0 }),
  clearCache: async (): Promise<CacheStats> => ({ entries: 0, size: 0, hits: 0, misses: 0 }),
  getModelHealth: async (): Promise<{ models: ModelHealthItem[] }> => ({ models: [] }),
  desktopExec: async (_command: string): Promise<{
    ok: boolean;
    stdout: string;
    stderr: string;
    exit_code: number;
    duration_ms: number;
  }> => ({
    ok: false,
    stdout: '',
    stderr: UNSUPPORTED_WEB_MSG,
    exit_code: 1,
    duration_ms: 0,
  }),
};
