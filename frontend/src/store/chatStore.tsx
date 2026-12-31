import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { extractToolFileTarget, toolBrief } from '@/lib/utils';
import { isInterruptedInjection, mapHistoryMessages, readStoredJSON } from './helpers';
import {
  applyPresenterUpdate,
  deferredQueue,
  refPreview,
  restoreSnapshot,
  waitingQueue,
  type PresenterUpdate,
  type StepNode,
  type TurnView,
  type TurnViewSnapshot,
} from '@/lib/presenter';
import { useUIStore } from './uiStore';
import { useWorkbenchStore } from './workbenchStore';
import type {
  ApprovalRecord,
  AskUserPayload,
  AssistantTurnData,
  Attachment,
  ChatEntry,
  ConfirmPayload,
  DryRunEventData,
  InterviewPlan,
  InterviewResponse,
  InterviewState,
  MetricsData,
  PlanApprovalPayload,
  ProactiveMessageData,
  RequirementSheet,
  ToolCallItem,
  ToolGroup,
} from '@/lib/types';

interface QueuedFollowUp {
  text: string;
  attachments: Attachment[];
}

interface SessionStreamState {
  sessionId: string;
  abort: AbortController;
  entries: ChatEntry[];
  queuedCount: number;
  queuedPreview: string;
  steered: boolean;
  pendingAsk: AskUserPayload | null;
  /** 已收到 done 事件：侧栏「生成中」立即清除，不等流 Promise 收尾清理。 */
  finished?: boolean;
  /** presenter 投影（审批/排队/步骤/打断的语义状态源）。 */
  presenterView?: TurnView | null;
  /** 投影降级原因（归约 err / revision 跳号）：非空时 UI 标注并回旧渲染。 */
  presenterDegraded?: string;
  /** 队列条当前由投影驱动（区分本地 followup 队列）。 */
  presenterQueueDriven?: boolean;
}

const MASTER_MODE_STORAGE_KEY = 'flintway_master_mode_map';
const INTERVIEW_MODE_STORAGE_KEY = 'flintway_interview_mode';
const PROACTIVE_SEEN_STORAGE_KEY = 'flintway_proactive_seen_ids';
const PROACTIVE_CURSOR_STORAGE_KEY = 'flintway_proactive_cursor';
const PRESENTER_SNAPSHOTS_STORAGE_KEY = 'flintway_presenter_snapshots';

/** 轮次快照存浏览器本地供刷新/切回恢复历史投影；清缓存即丢（需桌面端跨设备）。 */
function persistPresenterSnapshot(sessionKey: string, snap: TurnViewSnapshot) {
  try {
    const all = readStoredJSON<Record<string, TurnViewSnapshot>>(
      PRESENTER_SNAPSHOTS_STORAGE_KEY,
      {}
    );
    all[sessionKey] = snap;
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 20))) delete all[k];
    localStorage.setItem(PRESENTER_SNAPSHOTS_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // 配额不足时放弃快照：实时投影不受影响，历史降级为消息记录
  }
}

function readPresenterSnapshot(sessionKey: string): TurnView | null {
  const all = readStoredJSON<Record<string, TurnViewSnapshot>>(
    PRESENTER_SNAPSHOTS_STORAGE_KEY,
    {}
  );
  const snap = all[sessionKey];
  return snap ? restoreSnapshot(snap) : null;
}

/** confirm-plan 未返回 execution_prompt 时，按计划/需求单在前端合成执行指令。 */
function synthesizeExecutionPrompt(
  goal: string,
  plan?: InterviewPlan | null,
  sheet?: RequirementSheet | null
): string {
  const lines: string[] = [`请按以下已确认的实施计划执行：${plan?.goal || sheet?.goal || goal}`];
  if (sheet?.decisions?.length) {
    lines.push('', '需求单（已确认的决策）：');
    for (const d of sheet.decisions) lines.push(`- ${d.label || d.value}`);
  }
  if (sheet?.undecided?.length) {
    lines.push(`- 以下为默认值假设，如不合适可调整：${sheet.undecided.join('、')}`);
  }
  if (plan?.in_scope?.length) lines.push('', '范围（做）：', ...plan.in_scope.map((x) => `- ${x}`));
  if (plan?.out_of_scope?.length) lines.push('', '范围（不做）：', ...plan.out_of_scope.map((x) => `- ${x}`));
  if (plan?.steps?.length) {
    lines.push('', '步骤：');
    plan.steps.forEach((st, i) => {
      lines.push(`${i + 1}. ${st.title}${st.detail ? `：${st.detail}` : ''}${st.acceptance ? `（验收：${st.acceptance}）` : ''}`);
    });
  }
  if (plan?.tradeoffs?.length) lines.push('', '取舍：', ...plan.tradeoffs.map((x) => `- ${x}`));
  if (plan?.acceptance?.length) lines.push('', '验收方式：', ...plan.acceptance.map((x) => `- ${x}`));
  if (plan?.risks?.length) lines.push('', '风险：', ...plan.risks.map((x) => `- ${x}`));
  return lines.join('\n');
}

export interface ChatContextValue {
  entries: ChatEntry[];
  busy: boolean;
  streamingSessionId: string;
  streamingSessionIds: string[];
  queuedCount: number;
  queuedPreview: string;
  steered: boolean;
  masterMode: boolean;
  masterModeLocked: boolean;
  setMasterMode: (enabled: boolean) => void;
  liveSteps: StepNode[];
  /** 当前会话的 presenter 投影；null 表示旧后端/尚无投影（兼容渲染）。 */
  presenterView: TurnView | null;
  presenterDegraded: string;
  lastDryRun: DryRunEventData | null;
  attachments: Attachment[];
  setAttachments: React.Dispatch<React.SetStateAction<Attachment[]>>;
  uploadingAttachments: boolean;
  useKnowledge: boolean;
  setUseKnowledge: React.Dispatch<React.SetStateAction<boolean>>;
  uploadFiles: (files: File[]) => Promise<void>;
  pickAttachments: () => Promise<void>;
  sendMessage: (overrideText?: string, overrideAttachments?: Attachment[]) => Promise<void>;
  stopStreaming: () => void;
  clearQueue: () => Promise<void>;
  rollbackToTurn: (turnIndex: number, silent?: boolean) => Promise<boolean>;

  pendingConfirm: ConfirmPayload | null;
  submitConfirm: (approved: boolean, alwaysAllow?: boolean, fastAllow?: boolean, reason?: string) => Promise<void>;
  pendingAsk: AskUserPayload | null;
  submitAsk: (answers: Record<string, string>) => Promise<void>;
  pendingPlan: PlanApprovalPayload | null;
  submitPlan: (approved: boolean, feedback: string) => Promise<void>;
  approvalHistory: ApprovalRecord[];

  /** 「先问清再做」开关：开启后发送走 interview/start 而非普通 chat */
  interviewMode: boolean;
  setInterviewMode: (enabled: boolean) => void;
  interview: InterviewState | null;
  startInterview: (goal: string) => Promise<void>;
  answerInterview: (value: string) => Promise<void>;
  justDoItInterview: () => Promise<void>;
  confirmInterviewPlan: (approved: boolean, feedback?: string) => Promise<void>;
  dismissInterview: () => void;
}

const ChatContext = createContext<ChatContextValue | null>(null);

export function ChatProvider({ children }: { children: React.ReactNode }) {
  const { restoreToComposer, setActiveView } = useUIStore();
  const {
    caps,
    callNative,
    currentSessionId,
    currentModel,
    loadSessions,
    setMetrics,
    setContextTokens,
    setMaxContextTokens,
    registerChatBridge,
  } = useWorkbenchStore();

  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [streamingSessionIds, setStreamingSessionIds] = useState<string[]>([]);
  const [queuedCount, setQueuedCount] = useState(0);
  const [queuedPreview, setQueuedPreview] = useState('');
  const [steered, setSteered] = useState(false);
  const [lastDryRun, setLastDryRun] = useState<DryRunEventData | null>(null);
  const [liveSteps, setLiveSteps] = useState<StepNode[]>([]);
  const [presenterView, setPresenterView] = useState<TurnView | null>(null);
  const [presenterDegraded, setPresenterDegraded] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploadingAttachments, setUploadingAttachments] = useState(false);
  const [useKnowledge, setUseKnowledge] = useState<boolean>(false);
  const [masterModeMap, setMasterModeMap] = useState<Record<string, boolean>>(() =>
    readStoredJSON<Record<string, boolean>>(MASTER_MODE_STORAGE_KEY, {})
  );

  const [interviewMode, setInterviewModeState] = useState<boolean>(() =>
    readStoredJSON<boolean>(INTERVIEW_MODE_STORAGE_KEY, false)
  );
  const [interview, setInterview] = useState<InterviewState | null>(null);
  const interviewRef = useRef<InterviewState | null>(null);
  interviewRef.current = interview;
  const setInterviewMode = useCallback((enabled: boolean) => {
    setInterviewModeState(enabled);
    try {
      localStorage.setItem(INTERVIEW_MODE_STORAGE_KEY, JSON.stringify(enabled));
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const [pendingConfirm, setPendingConfirm] = useState<ConfirmPayload | null>(null);
  const [pendingAsk, setPendingAsk] = useState<AskUserPayload | null>(null);
  const [pendingPlan, setPendingPlan] = useState<PlanApprovalPayload | null>(null);
  const [approvalHistory, setApprovalHistory] = useState<ApprovalRecord[]>(() =>
    readStoredJSON('flintway_approvals', [])
  );

  const streamsRef = useRef<Map<string, SessionStreamState>>(new Map());
  const followUpQueuesRef = useRef<Map<string, QueuedFollowUp[]>>(new Map());
  const masterModeMapRef = useRef<Record<string, boolean>>(masterModeMap);
  masterModeMapRef.current = masterModeMap;
  const entriesRef = useRef<ChatEntry[]>(entries);
  const updateEntries = useCallback((action: React.SetStateAction<ChatEntry[]>) => {
    const next = typeof action === 'function' ? action(entriesRef.current) : action;
    entriesRef.current = next;
    setEntries(next);
  }, []);
  const currentSessionIdRef = useRef(currentSessionId);
  currentSessionIdRef.current = currentSessionId;
  const dispatchSendRef = useRef<
    (text?: string, atts?: Attachment[], internal?: { sessionId: string; seedEntries: ChatEntry[] }) => Promise<void>
  >(async () => {});

  /* ---------- 主动唤醒（proactive）：补投 + 实时订阅插入，按 id 去重 ---------- */
  const proactiveSeenRef = useRef<Set<string>>(
    new Set(readStoredJSON<string[]>(PROACTIVE_SEEN_STORAGE_KEY, []))
  );
  const proactiveBufferRef = useRef<ProactiveMessageData[]>([]);

  const insertProactive = useCallback(
    (msg: ProactiveMessageData) => {
      if (!msg.id || proactiveSeenRef.current.has(msg.id)) return;
      proactiveSeenRef.current.add(msg.id);
      proactiveBufferRef.current = [...proactiveBufferRef.current, msg].slice(-50);
      try {
        localStorage.setItem(
          PROACTIVE_SEEN_STORAGE_KEY,
          JSON.stringify(Array.from(proactiveSeenRef.current).slice(-200))
        );
        const cursor = Math.floor(msg.at / 1000);
        const prev = readStoredJSON<number>(PROACTIVE_CURSOR_STORAGE_KEY, 0);
        if (cursor > prev) localStorage.setItem(PROACTIVE_CURSOR_STORAGE_KEY, JSON.stringify(cursor));
      } catch {
        // ignore storage quota errors
      }
      const entry: ChatEntry = { kind: 'proactive', data: msg };
      // 流式生成中同步写入该会话的流状态，避免下一分片覆盖掉刚插入的主动消息
      const stream = streamsRef.current.get(currentSessionIdRef.current || '__default__');
      if (stream && !stream.entries.some((e) => e.kind === 'proactive' && e.data.id === msg.id)) {
        stream.entries = [...stream.entries, entry];
      }
      updateEntries((prev) =>
        prev.some((e) => e.kind === 'proactive' && e.data.id === msg.id) ? prev : [...prev, entry]
      );
    },
    [updateEntries]
  );

  useEffect(() => {
    let cancelled = false;
    // 页面加载补投：since 用上次游标，失败静默（wasm 与后端都不可用时不打扰）
    const since = readStoredJSON<number>(PROACTIVE_CURSOR_STORAGE_KEY, 0);
    api
      .listProactiveMessages(since)
      .then((msgs) => {
        if (!cancelled) msgs.forEach(insertProactive);
      })
      .catch(() => {});

    // 在线实时：wasm subscribeProactive 为主，wasm 不可用时 api 层改走
    // /api/native/events SSE，择一生效；insertProactive 按 id 去重兜底。
    const unsubscribe = api.subscribeProactiveMessages(insertProactive);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [insertProactive]);

  const activeKey = currentSessionId || '__default__';
  const busy = streamingSessionIds.includes(activeKey);
  const streamingSessionId = streamingSessionIds[0] || '';
  const masterMode = Boolean(masterModeMap[activeKey]);
  const masterModeLocked = useMemo(
    () => entries.some((e) => e.kind === 'user' || e.kind === 'assistant'),
    [entries]
  );

  const persistMasterMode = useCallback((key: string, enabled: boolean) => {
    setMasterModeMap((prev) => {
      if (prev[key] === enabled) return prev;
      const next = { ...prev, [key]: enabled };
      masterModeMapRef.current = next;
      try {
        localStorage.setItem(MASTER_MODE_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, []);

  const setMasterMode = useCallback(
    (enabled: boolean) => {
      if (entriesRef.current.some((e) => e.kind === 'user' || e.kind === 'assistant')) return;
      const key = currentSessionIdRef.current || '__default__';
      persistMasterMode(key, enabled);
    },
    [persistMasterMode]
  );

  const syncStreamingIds = useCallback(() => {
    setStreamingSessionIds(
      Array.from(streamsRef.current.entries())
        .filter(([, stream]) => !stream.finished)
        .map(([key]) => key)
    );
  }, []);

  useEffect(() => {
    const key = currentSessionId || '__default__';
    // 切换对话时以 streamsRef 为准重同步，避免旧对话「生成中」状态滞后
    syncStreamingIds();
    setAttachments([]);
    const active = streamsRef.current.get(key);
    if (active) {
      updateEntries(active.entries);
      setPendingAsk(active.pendingAsk);
      setQueuedCount(active.queuedCount);
      setQueuedPreview(active.queuedPreview);
      setSteered(active.steered);
      setPresenterView(active.presenterView || null);
      setPresenterDegraded(active.presenterDegraded || '');
      setLiveSteps(active.presenterView?.steps || []);
    } else {
      setPendingAsk(null);
      setQueuedCount(0);
      setQueuedPreview('');
      setSteered(false);
      // 无活跃流：从本地快照恢复上一轮历史投影（待处理审批已收口取消）
      const restored = readPresenterSnapshot(key);
      setPresenterView(restored);
      setPresenterDegraded('');
      setLiveSteps(restored?.steps || []);
    }
  }, [currentSessionId, syncStreamingIds, updateEntries]);

  const loadSessionMessages = useCallback(async (id: string) => {
    syncStreamingIds();
    const key = id || '__default__';
    // 同步更新 ref，避免 switchSession 后尚未重渲染时丢弃消息或漏接流式分片
    currentSessionIdRef.current = id;
    const active = streamsRef.current.get(key);
    if (active) {
      updateEntries(active.entries);
      setPendingAsk(active.pendingAsk);
      setQueuedCount(active.queuedCount);
      setQueuedPreview(active.queuedPreview);
      setSteered(active.steered);
      setPresenterView(active.presenterView || null);
      setPresenterDegraded(active.presenterDegraded || '');
      setLiveSteps(active.presenterView?.steps || []);
      return;
    }
    setPendingAsk(null);
    setQueuedCount(0);
    setQueuedPreview('');
    setSteered(false);
    const restored = readPresenterSnapshot(key);
    setPresenterView(restored);
    setPresenterDegraded('');
    setLiveSteps(restored?.steps || []);
    try {
      const data = await api.getSessionMessages(id);
      if ((currentSessionIdRef.current || '__default__') !== key) return;
      if (streamsRef.current.has(key)) return;
      const history = mapHistoryMessages(data.messages || []);
      // 主动消息不属于会话历史，加载历史后把已补投的重新挂回对话流末尾
      const buffered = proactiveBufferRef.current.filter(
        (m) => !history.some((e) => e.kind === 'proactive' && e.data.id === m.id)
      );
      updateEntries([...history, ...buffered.map((m) => ({ kind: 'proactive' as const, data: m }))]);
    } catch {
      if ((currentSessionIdRef.current || '__default__') === key && !streamsRef.current.has(key)) {
        updateEntries([]);
      }
    }
  }, [syncStreamingIds, updateEntries]);

  useEffect(() => {
    registerChatBridge({
      setEntries: updateEntries,
      clearLiveSteps: () => setLiveSteps([]),
      isBusy: () => {
        const stream = streamsRef.current.get(currentSessionIdRef.current || '__default__');
        return Boolean(stream && !stream.finished);
      },
      stopStreaming: () => {
        const sid = currentSessionIdRef.current;
        const key = sid || '__default__';
        followUpQueuesRef.current.delete(key);
        streamsRef.current.get(key)?.abort.abort();
        void api.stopChatStream(sid || undefined).catch(() => {});
        void api.stopChat(sid || undefined).catch(() => {});
      },
      getEntryCount: () => entriesRef.current.length,
      loadMessages: loadSessionMessages,
    });
  }, [registerChatBridge, loadSessionMessages, updateEntries]);

  const rollbackToTurn = useCallback(
    async (turnIndex: number, silent = false): Promise<boolean> => {
      if (busy) {
        toast.info('当前有任务正在执行，请先停止');
        return false;
      }
      const targetUser = entriesRef.current.find(
        (it) => it.kind === 'user' && it.data.turnIndex === turnIndex
      );
      const origContent = targetUser && targetUser.kind === 'user' ? targetUser.data.content : '';
      const origAttachments =
        targetUser && targetUser.kind === 'user' && targetUser.data.attachments
          ? [...targetUser.data.attachments]
          : [];

      const applyRestore = (serverContent?: string) => {
        if (silent) return;
        const textToRestore = (serverContent || origContent || '').trim();
        if (origAttachments.length > 0) {
          setAttachments(origAttachments);
        } else {
          setAttachments([]);
        }
        restoreToComposer(textToRestore);
        toast.success('已回退，原消息已放回输入框');
      };

      try {
        const res = await api.rollbackSession(turnIndex);
        if (res.messages) {
          updateEntries(mapHistoryMessages(res.messages));
        } else if (currentSessionId) {
          await loadSessionMessages(currentSessionId);
        } else {
          updateEntries((prev) => {
            const idx = prev.findIndex((it) => it.kind === 'user' && it.data.turnIndex === turnIndex);
            return idx >= 0 ? prev.slice(0, idx) : prev;
          });
        }
        applyRestore(res.content);
        return true;
      } catch (e) {
        const msg = (e as Error).message || '';
        // 若该轮次因网络中断未写入后端历史，回退或重试时在前端同步截断即可
        if (msg.includes('未找到第')) {
          updateEntries((prev) => {
            const idx = prev.findIndex((it) => it.kind === 'user' && it.data.turnIndex === turnIndex);
            return idx >= 0 ? prev.slice(0, idx) : prev;
          });
          applyRestore(origContent);
          return true;
        }
        toast.error('回退失败: ' + msg);
        return false;
      }
    },
    [busy, currentSessionId, loadSessionMessages, restoreToComposer, updateEntries]
  );

  const uploadFiles = useCallback(async (files: File[]) => {
    if (!files.length) return;
    setUploadingAttachments(true);
    try {
      const data = await api.uploadFiles(files);
      if (data.files?.length) {
        setAttachments((prev) => [...prev, ...data.files].slice(0, 8));
        toast.success(`已添加 ${data.files.length} 个附件`);
      }
    } catch (e) {
      toast.error('上传附件失败: ' + (e as Error).message);
    } finally {
      setUploadingAttachments(false);
    }
  }, []);

  const pickAttachments = useCallback(async () => {
    if (caps.nativeFiles) {
      const res = await callNative('files.pick');
      const picked = (res?.files as Attachment[] | undefined) || [];
      if (picked.length) {
        setAttachments((prev) => [...prev, ...picked].slice(0, 8));
        toast.success(`已添加 ${picked.length} 个附件`);
      }
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = 'image/*,.pdf,.md,.markdown,.txt,.json,.csv,.yaml,.yml,.xml';
    input.onchange = () => {
      const files = Array.from(input.files || []);
      if (files.length) void uploadFiles(files);
    };
    input.click();
  }, [caps.nativeFiles, callNative, uploadFiles]);

  const clearQueue = useCallback(async () => {
    const sid = currentSessionIdRef.current;
    const key = sid || '__default__';
    followUpQueuesRef.current.delete(key);
    const st = streamsRef.current.get(key);
    if (st) {
      st.queuedCount = 0;
      st.queuedPreview = '';
      st.steered = false;
    }
    setQueuedCount(0);
    setQueuedPreview('');
    setSteered(false);
    try {
      await api.clearQueue(sid || undefined);
    } catch {
      // ignore
    }
  }, []);

  const stopStreaming = useCallback(() => {
    const sid = currentSessionIdRef.current;
    const key = sid || '__default__';
    followUpQueuesRef.current.delete(key);
    streamsRef.current.get(key)?.abort.abort();
    // Wasm 流与 HTTP 后端双通道停止，任一不可用都不影响另一个
    void api.stopChatStream(sid || undefined).catch(() => {});
    void api.stopChat(sid || undefined).catch(() => {});
  }, []);

  const dispatchSend = useCallback(
    async (
      overrideText?: string,
      overrideAttachments?: Attachment[],
      internal?: { sessionId: string; seedEntries: ChatEntry[] }
    ) => {
      const text = (overrideText ?? '').trim();
      const atts = overrideAttachments ? [...overrideAttachments] : [...attachments];
      if (!text && atts.length === 0) return;

      if (!currentModel) {
        toast.info('请先配置默认模型与 API Key');
        setActiveView('models');
        return;
      }

      if (!internal && !overrideAttachments) {
        setAttachments([]);
      }

      const streamSid = internal ? internal.sessionId : currentSessionIdRef.current;
      const streamKey = streamSid || '__default__';
      const existingStream = streamsRef.current.get(streamKey);
      const sessionMasterMode = Boolean(masterModeMapRef.current[streamKey]);

      // 已收到 done 的流只剩收尾清理：新消息直接开新流，不能再往
      // 正在结束的 runner 里 queueSteer（会被 ClearQueuedInputs 清掉而丢失）
      if (existingStream && !existingStream.finished) {
        if (sessionMasterMode) {
          try {
            const res = await api.queueSteer(text, atts, streamSid || undefined);
            const nextCount = res.queued || 1;
            const nextPreview = text || (atts.length ? `[${atts.length} 个附件]` : '');
            const nextSteered = Boolean(res.steered);
            existingStream.queuedCount = nextCount;
            existingStream.queuedPreview = nextPreview;
            existingStream.steered = nextSteered;
            if ((currentSessionIdRef.current || '__default__') === streamKey) {
              setQueuedCount(nextCount);
              setQueuedPreview(nextPreview);
              setSteered(nextSteered);
            }
          } catch (e) {
            toast.error('插话失败: ' + (e as Error).message);
          }
        } else {
          const q = followUpQueuesRef.current.get(streamKey) || [];
          q.push({ text, attachments: atts });
          followUpQueuesRef.current.set(streamKey, q);
          const first = q[0];
          const nextPreview = first.text || (first.attachments.length ? `[${first.attachments.length} 个附件]` : '');
          existingStream.queuedCount = q.length;
          existingStream.queuedPreview = nextPreview;
          existingStream.steered = false;
          if ((currentSessionIdRef.current || '__default__') === streamKey) {
            setQueuedCount(q.length);
            setQueuedPreview(nextPreview);
            setSteered(false);
          }
        }
        return;
      }

      // 首次发送时锁定该对话的主人模式设置并持久化
      persistMasterMode(streamKey, sessionMasterMode);

      const initialEntries = internal
        ? internal.seedEntries
        : existingStream?.finished && (currentSessionIdRef.current || '__default__') !== streamKey
          ? existingStream.entries
          : entriesRef.current;
      let turnIdx = initialEntries.filter((e) => e.kind === 'user').length;
      const userId = `u_${Date.now()}`;
      let activeTurnId = `a_${Date.now()}`;

      const pendingQueue = followUpQueuesRef.current.get(streamKey) || [];
      const initQueuedCount = pendingQueue.length;
      const initQueuedPreview =
        pendingQueue.length > 0
          ? pendingQueue[0].text || (pendingQueue[0].attachments.length ? `[${pendingQueue[0].attachments.length} 个附件]` : '')
          : '';

      const ctrl = new AbortController();
      const state: SessionStreamState = {
        sessionId: streamSid,
        abort: ctrl,
        entries: initialEntries,
        queuedCount: initQueuedCount,
        queuedPreview: initQueuedPreview,
        steered: false,
        pendingAsk: null,
      };
      streamsRef.current.set(streamKey, state);
      syncStreamingIds();
      if ((currentSessionIdRef.current || '__default__') === streamKey) {
        setQueuedCount(initQueuedCount);
        setQueuedPreview(initQueuedPreview);
        setSteered(false);
        setPresenterView(null);
        setPresenterDegraded('');
        setLiveSteps([]);
      }

      const applyStreamEntries = (updater: (prev: ChatEntry[]) => ChatEntry[]) => {
        const next = updater(state.entries);
        state.entries = next;
        // 同一会话已开新流时，旧流的迟到更新不能覆盖新流的条目
        if (
          streamsRef.current.get(streamKey) === state &&
          (currentSessionIdRef.current || '__default__') === streamKey
        ) {
          updateEntries(next);
        }
      };

      applyStreamEntries((prev) => {
        const nextTurnIdx = prev.filter((e) => e.kind === 'user').length;
        turnIdx = nextTurnIdx;
        return [
          ...prev,
          { kind: 'user', data: { id: userId, content: text, attachments: atts, turnIndex: nextTurnIdx } },
          {
            kind: 'assistant',
            data: {
              id: activeTurnId,
              turnIndex: nextTurnIdx,
              promptForRetry: text,
              attachmentsForRetry: atts,
              reasoning: '',
              content: '',
              toolGroups: [],
              retries: [],
              status: 'streaming',
              startedAt: Date.now(),
            },
          },
        ];
      });

      const updateTurn = (turnId: string, updater: (t: AssistantTurnData) => AssistantTurnData) => {
        applyStreamEntries((prev) =>
          prev.map((item) =>
            item.kind === 'assistant' && item.data.id === turnId
              ? { kind: 'assistant', data: updater(item.data) }
              : item
          )
        );
      };

      const dispatchEvent = (eventName: string, dataStr: string) => {
        if (!dataStr) return;
        let payload: Record<string, unknown> = {};
        try {
          payload = JSON.parse(dataStr);
        } catch {
          return;
        }
        switch (eventName) {
          case 'reasoning':
            if (typeof payload.text === 'string' && payload.text) {
              updateTurn(activeTurnId, (t) => ({ ...t, reasoning: t.reasoning + payload.text }));
            }
            break;
          case 'chunk':
            if (typeof payload.text === 'string' && payload.text) {
              updateTurn(activeTurnId, (t) => ({ ...t, content: t.content + payload.text }));
            }
            break;
          case 'tool': {
            const id = String(payload.id || `tc_${Date.now()}`);
            const name = String(payload.name || 'tool');
            const args = String(payload.arguments || '{}');
            const phase = (payload.phase as ToolCallItem['phase']) || 'start';
            const detail = typeof payload.detail === 'string' ? payload.detail : undefined;
            const brief = toolBrief(args, name);
            const target = extractToolFileTarget(name, args);
            updateTurn(activeTurnId, (t) => {
              const groups = t.toolGroups.map((g) => ({ ...g, calls: [...g.calls] }));
              let grp: ToolGroup | undefined;
              if (target) {
                grp = groups.find((g) => g.key === `${name}:${target.path}`);
              } else {
                grp = groups.find((g) => g.calls.some((c) => c.id === id));
              }
              if (!grp) {
                grp = {
                  key: target ? `${name}:${target.path}` : `single:${id}`,
                  name,
                  filePath: target?.path,
                  calls: [],
                };
                groups.push(grp);
              }
              const existingIdx = grp.calls.findIndex((c) => c.id === id);
              if (existingIdx >= 0) {
                const prevCall = grp.calls[existingIdx];
                grp.calls[existingIdx] = {
                  ...prevCall,
                  phase,
                  detail: detail ?? prevCall.detail,
                  arguments: args || prevCall.arguments,
                  brief: brief || prevCall.brief,
                  durationMs:
                    phase === 'done' || phase === 'error' || phase === 'denied'
                      ? Date.now() - prevCall.startedAt
                      : prevCall.durationMs,
                };
              } else {
                grp.calls.push({
                  id,
                  name,
                  arguments: args,
                  phase,
                  detail,
                  brief,
                  startedAt: Date.now(),
                });
              }
              return { ...t, toolGroups: groups };
            });
            break;
          }
          case 'failover':
          case 'retry': {
            const msg =
              typeof payload.message === 'string'
                ? payload.message
                : typeof payload.reason === 'string'
                ? payload.reason
                : '模型重试/故障切换中…';
            updateTurn(activeTurnId, (t) => ({
              ...t,
              retries: [...t.retries, { id: `r_${Date.now()}_${Math.random()}`, message: msg }],
            }));
            break;
          }
          case 'steps':
            // 旧后端兼容：有 presenter 投影时步骤以投影为准，不被全量事件覆盖
            if (
              Array.isArray(payload.steps) &&
              !state.presenterView &&
              (currentSessionIdRef.current || '__default__') === streamKey
            ) {
              setLiveSteps(
                (payload.steps as Array<{ title?: string; text?: string; status?: string }>).map(
                  (st, i) => ({
                    id: `step-${i}`,
                    title: st.title || st.text || `步骤 ${i + 1}`,
                    status: (st.status as StepNode['status']) || 'pending',
                  })
                )
              );
            }
            break;
          case 'presenter': {
            const update = payload as unknown as PresenterUpdate;
            const { view, gap } = applyPresenterUpdate(state.presenterView || null, update);
            state.presenterView = view;
            if (update.err) state.presenterDegraded = update.err;
            else if (gap) state.presenterDegraded = '投影 revision 跳号，部分状态可能不完整';
            if (update.snapshot) persistPresenterSnapshot(streamKey, update.snapshot);
            if ((currentSessionIdRef.current || '__default__') === streamKey) {
              setPresenterView(view);
              setPresenterDegraded(state.presenterDegraded || '');
              setLiveSteps(view.steps || []);
              // 排队条由投影 waiting 队列驱动；本地 followup 队列（非主人
              // 模式）不在 core 队列里，投影无等待项时不抢显示。
              const waiting = waitingQueue(view);
              const deferred = deferredQueue(view);
              if (waiting.length > 0) {
                state.presenterQueueDriven = true;
                const head = waiting[0];
                state.queuedCount = waiting.length;
                state.queuedPreview =
                  refPreview(head.ref) ||
                  (head.attachment_refs?.length ? `[${head.attachment_refs.length} 个附件]` : '');
                state.steered = head.mode === 'steer' || head.mode === 'preempt';
                setQueuedCount(state.queuedCount);
                setQueuedPreview(state.queuedPreview);
                setSteered(state.steered);
              } else if (state.presenterQueueDriven && !followUpQueuesRef.current.get(streamKey)?.length) {
                state.presenterQueueDriven = false;
                state.queuedCount = deferred.length;
                state.queuedPreview = deferred.length ? refPreview(deferred[0].ref) : '';
                state.steered = false;
                setQueuedCount(state.queuedCount);
                setQueuedPreview(state.queuedPreview);
                setSteered(false);
              }
            }
            break;
          }
          case 'injected': {
            const msg = typeof payload.message === 'string' ? payload.message : '';
            const injAtts = (payload.attachments as Attachment[]) || [];
            // steer/preempt 注入意味着上一轮被插话打断（可能正文为空），
            // 不能标成 done 显示「已完成」；inject/followup 才是正常完成。
            const preemptConsumed =
              typeof payload.id === 'string' &&
              Boolean(state.presenterView?.preempt?.consumed_ids?.includes(payload.id));
            const interrupted =
              preemptConsumed || isInterruptedInjection(payload.mode, sessionMasterMode);
            const finishedId = activeTurnId;
            const nextTurnId = `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            activeTurnId = nextTurnId;
            turnIdx += 1;
            const injectedTurnIdx = turnIdx;
            // 有投影时队列计数由 presenter waiting 队列驱动，这里不重复扣减
            if (!state.presenterView) {
              state.queuedCount = Math.max(0, state.queuedCount - 1);
              if (state.queuedCount === 0) state.queuedPreview = '';
              if ((currentSessionIdRef.current || '__default__') === streamKey) {
                setQueuedCount(state.queuedCount);
                setQueuedPreview(state.queuedPreview);
              }
            }
            applyStreamEntries((prev) => [
              ...prev.map((item) =>
                item.kind === 'assistant' && item.data.id === finishedId
                  ? {
                      kind: 'assistant' as const,
                      data: {
                        ...item.data,
                        status: interrupted ? ('aborted' as const) : ('done' as const),
                        interrupted,
                        finishedAt: Date.now(),
                      },
                    }
                  : item
              ),
              {
                kind: 'user',
                data: {
                  id: `u_inj_${Date.now()}`,
                  content: msg,
                  attachments: injAtts,
                  turnIndex: injectedTurnIdx,
                },
              },
              {
                kind: 'assistant',
                data: {
                  id: nextTurnId,
                  turnIndex: injectedTurnIdx,
                  promptForRetry: msg,
                  attachmentsForRetry: injAtts,
                  reasoning: '',
                  content: '',
                  toolGroups: [],
                  retries: [],
                  status: 'streaming',
                  startedAt: Date.now(),
                },
              },
            ]);
            break;
          }
          case 'confirm':
          case 'tool_confirm':
          case 'confirm_request': {
            const confirmPayload = payload as unknown as ConfirmPayload;
            if (confirmPayload.confirm_id && (currentSessionIdRef.current || '__default__') === streamKey) {
              setPendingConfirm(confirmPayload);
            }
            break;
          }
          case 'plan_approval':
          case 'plan': {
            const planPayload = payload as unknown as PlanApprovalPayload;
            if (planPayload.plan_id && (currentSessionIdRef.current || '__default__') === streamKey) {
              setPendingPlan(planPayload);
            }
            break;
          }
          case 'ask_user': {
            const askPayload = payload as unknown as AskUserPayload;
            state.pendingAsk = askPayload;
            if ((currentSessionIdRef.current || '__default__') === streamKey) {
              setPendingAsk(askPayload);
            }
            break;
          }
          case 'metrics':
            if ((currentSessionIdRef.current || '__default__') === streamKey) {
              setMetrics(payload as unknown as MetricsData);
            }
            break;
          case 'context':
            if ((currentSessionIdRef.current || '__default__') === streamKey) {
              setContextTokens(Number(payload.tokens || 0));
              setMaxContextTokens(Number(payload.max_tokens || 24000));
            }
            break;
          case 'error':
            updateTurn(activeTurnId, (t) => ({
              ...t,
              status: 'error',
              error: String(payload.error || '执行出错'),
              finishedAt: Date.now(),
            }));
            break;
          case 'done': {
            updateTurn(activeTurnId, (t) => ({
              ...t,
              status: payload.aborted
                ? 'aborted'
                : t.status === 'error'
                ? 'error'
                : 'done',
              finishedAt: Date.now(),
            }));
            // 立即清掉侧栏「生成中」：不等 streamChat Promise 收尾
            // （wasm defer 清理/落盘 + loadSessions），否则切走后旧对话
            // 的生成中徽标会滞后。有排队 followup 待续跑时保持生成中。
            if (!followUpQueuesRef.current.get(streamKey)?.length) {
              state.finished = true;
              syncStreamingIds();
            }
            break;
          }
        }
      };

      try {
        const res = await api.streamChat(
          {
            message: text,
            attachments: atts,
            use_knowledge: useKnowledge,
            session_id: streamSid || undefined,
          },
          dispatchEvent
        );
        if (ctrl.signal.aborted || res.aborted) {
          followUpQueuesRef.current.delete(streamKey);
          updateTurn(activeTurnId, (t) => ({
            ...t,
            status: 'aborted',
            finishedAt: t.finishedAt || Date.now(),
          }));
        } else if (!res.ok) {
          followUpQueuesRef.current.delete(streamKey);
          updateTurn(activeTurnId, (t) =>
            t.status === 'error'
              ? t
              : {
                  ...t,
                  status: 'error',
                  error: res.error || '执行出错',
                  finishedAt: t.finishedAt || Date.now(),
                }
          );
        } else {
          updateTurn(activeTurnId, (t) => ({
            ...t,
            status: t.status === 'streaming' ? 'done' : t.status,
            finishedAt: t.finishedAt || Date.now(),
          }));
        }
      } catch (e) {
        const err = e as Error;
        if (err.name === 'AbortError' || ctrl.signal.aborted) {
          followUpQueuesRef.current.delete(streamKey);
          updateTurn(activeTurnId, (t) => ({ ...t, status: 'aborted', finishedAt: Date.now() }));
        } else {
          followUpQueuesRef.current.delete(streamKey);
          updateTurn(activeTurnId, (t) => ({
            ...t,
            status: 'error',
            error: `请求失败：${err.message}`,
            finishedAt: Date.now(),
          }));
        }
      } finally {
        // done 后用户可能已开新流覆盖同一 key：旧流收尾不能删掉新流，
        // 排队 followup 留给新流的 finally 续跑，也不能清新流的交互卡。
        const isCurrentStream = streamsRef.current.get(streamKey) === state;
        if (isCurrentStream) {
          streamsRef.current.delete(streamKey);
        }
        syncStreamingIds();
        let nextQueued: QueuedFollowUp | undefined;
        if (isCurrentStream) {
          const q = followUpQueuesRef.current.get(streamKey);
          if (q && q.length > 0) {
            nextQueued = q.shift();
            if (q.length === 0) followUpQueuesRef.current.delete(streamKey);
          }
        }
        if (isCurrentStream && (currentSessionIdRef.current || '__default__') === streamKey) {
          setPendingConfirm(null);
          setPendingAsk(null);
          setPendingPlan(null);
          if (!nextQueued) {
            setQueuedCount(0);
            setQueuedPreview('');
            setSteered(false);
          }
        }
        void loadSessions();
        if (nextQueued) {
          const queuedItem = nextQueued;
          const carryEntries = state.entries;
          window.setTimeout(() => {
            void dispatchSendRef.current(queuedItem.text, queuedItem.attachments, {
              sessionId: streamSid,
              seedEntries: carryEntries,
            });
          }, 0);
        }
      }
    },
    [
      attachments,
      currentModel,
      loadSessions,
      persistMasterMode,
      setActiveView,
      setContextTokens,
      setMaxContextTokens,
      setMetrics,
      syncStreamingIds,
      updateEntries,
      useKnowledge,
    ]
  );
  dispatchSendRef.current = dispatchSend;

  /* ---------- 反问式需求摸底（interview） ---------- */

  /** 把后端访谈响应落到卡片状态；已就绪且带执行指令时直接发出执行。 */
  const applyInterviewResponse = useCallback(
    (goal: string, res: InterviewResponse) => {
      if (res.stage === 'aborted') {
        setInterview(null);
        toast.info('访谈已结束');
        return;
      }
      if (res.stage === 'ready' && res.execution_prompt) {
        setInterview(null);
        void dispatchSend(res.execution_prompt, []);
        return;
      }
      setInterview({
        interviewId: res.interview_id,
        goal,
        stage: res.stage,
        question: res.question || null,
        sheet: res.sheet || null,
        plan: res.plan || null,
        degraded: Boolean(res.degraded),
        busy: false,
      });
    },
    [dispatchSend]
  );

  const startInterview = useCallback(
    async (goal: string) => {
      const text = goal.trim();
      if (!text) return;
      setInterview({ interviewId: '', goal: text, stage: 'decompose', busy: true });
      try {
        const res = await api.interviewStart(text, currentSessionIdRef.current || undefined);
        applyInterviewResponse(text, res);
      } catch (e) {
        // 优雅降级：反问后端不可用时不丢消息，改按普通对话发送
        setInterview(null);
        toast.warning(`「先问清再做」暂不可用（${(e as Error).message}），已按普通消息发送`);
        await dispatchSend(text);
      }
    },
    [applyInterviewResponse, dispatchSend]
  );

  const runInterviewStep = useCallback(
    async (fn: (id: string) => Promise<InterviewResponse>, failLabel: string) => {
      const cur = interviewRef.current;
      if (!cur || !cur.interviewId || cur.busy) return;
      setInterview({ ...cur, busy: true, error: undefined });
      try {
        const res = await fn(cur.interviewId);
        applyInterviewResponse(cur.goal, res);
      } catch (e) {
        setInterview({ ...cur, busy: false, error: `${failLabel}失败：${(e as Error).message}` });
      }
    },
    [applyInterviewResponse]
  );

  const answerInterview = useCallback(
    (value: string) => runInterviewStep((id) => api.interviewAnswer(id, value), '提交回答'),
    [runInterviewStep]
  );
  const justDoItInterview = useCallback(
    () => runInterviewStep((id) => api.interviewJustDoIt(id), '跳过提问'),
    [runInterviewStep]
  );

  const confirmInterviewPlan = useCallback(
    async (approved: boolean, feedback?: string) => {
      const cur = interviewRef.current;
      if (!cur || !cur.interviewId || cur.busy) return;
      setInterview({ ...cur, busy: true, error: undefined });
      try {
        const res = await api.interviewConfirmPlan(cur.interviewId, approved, feedback);
        if (approved) {
          const prompt =
            res.execution_prompt ||
            synthesizeExecutionPrompt(cur.goal, res.plan || cur.plan, res.sheet || cur.sheet);
          setInterview(null);
          toast.success('计划已确认，开始执行');
          await dispatchSend(prompt, []);
          return;
        }
        // 提修改意见：后端应返回修订后的计划（stage 仍为 confirming）
        applyInterviewResponse(cur.goal, res);
        if (res.stage !== 'aborted') toast.info('已按修改意见更新计划，请再次确认');
      } catch (e) {
        if (approved) {
          // 确认接口不可用时仍按当前卡片上的计划执行，不让已确认的计划卡死
          const prompt = synthesizeExecutionPrompt(cur.goal, cur.plan, cur.sheet);
          setInterview(null);
          toast.warning(`确认接口暂不可用（${(e as Error).message}），已按当前计划直接执行`);
          await dispatchSend(prompt, []);
          return;
        }
        setInterview({ ...cur, busy: false, error: `提交修改意见失败：${(e as Error).message}` });
      }
    },
    [applyInterviewResponse, dispatchSend]
  );

  const dismissInterview = useCallback(() => setInterview(null), []);

  const sendMessage = useCallback(
    async (overrideText?: string, overrideAttachments?: Attachment[]) => {
      const text = (overrideText ?? '').trim();
      // 「先问清再做」开启且空闲时走访谈；生成中的插话/排队、带附件发送仍走普通 chat
      const activeStream = streamsRef.current.get(currentSessionIdRef.current || '__default__');
      if (
        interviewMode &&
        text &&
        overrideAttachments === undefined &&
        attachments.length === 0 &&
        (!activeStream || activeStream.finished) &&
        !interviewRef.current
      ) {
        await startInterview(text);
        return;
      }
      await dispatchSend(overrideText, overrideAttachments);
    },
    [attachments.length, dispatchSend, interviewMode, startInterview]
  );

  const submitConfirm = useCallback(
    async (approved: boolean, alwaysAllow = false, fastAllow = false, reason = '') => {
      const cur = pendingConfirm;
      setPendingConfirm(null);
      if (cur) {
        setApprovalHistory((prev) => {
          const next = [
            ...prev,
            {
              tool: cur.name,
              approved,
              always: alwaysAllow,
              reason: reason || cur.reason,
              at: new Date().toISOString(),
            },
          ].slice(-100);
          try {
            localStorage.setItem('flintway_approvals', JSON.stringify(next));
          } catch {
            // ignore storage quota errors
          }
          return next;
        });
        try {
          await api.submitConfirm({
            confirm_id: cur.confirm_id,
            approved,
            reason: reason || undefined,
            always_allow: alwaysAllow,
            fast_allow: fastAllow,
          });
        } catch (e) {
          toast.error('提交审批失败: ' + (e as Error).message);
        }
        toast[approved ? 'success' : 'info'](
          approved ? `已允许工具 ${cur.name}${alwaysAllow ? '（本会话总是允许）' : ''}` : `已拒绝工具 ${cur.name}`
        );
      }
    },
    [pendingConfirm]
  );

  const submitAsk = useCallback(
    async (answers: Record<string, string>) => {
      if (!pendingAsk) return;
      const key = currentSessionIdRef.current || '__default__';
      const st = streamsRef.current.get(key);
      const prevAsk = pendingAsk;
      const askId = pendingAsk.ask_id;
      if (st) st.pendingAsk = null;
      setPendingAsk(null);
      try {
        await api.submitAskUser(askId, answers);
      } catch (e) {
        if (st) st.pendingAsk = prevAsk;
        if ((currentSessionIdRef.current || '__default__') === key) {
          setPendingAsk(prevAsk);
        }
        toast.error('提交回答失败: ' + (e as Error).message);
      }
    },
    [pendingAsk]
  );

  const submitPlan = useCallback(
    async (approved: boolean, feedback: string) => {
      const cur = pendingPlan;
      setPendingPlan(null);
      if (!cur) return;
      try {
        await api.submitPlanApproval(cur.plan_id, approved, feedback);
      } catch (e) {
        toast.error('提交计划确认失败: ' + (e as Error).message);
        return;
      }
      toast[approved ? 'success' : 'info'](approved ? '计划已批准，开始执行' : '修改意见已提交');
    },
    [pendingPlan]
  );

  const value = useMemo<ChatContextValue>(
    () => ({
      entries,
      busy,
      streamingSessionId,
      streamingSessionIds,
      queuedCount,
      queuedPreview,
      steered,
      masterMode,
      masterModeLocked,
      setMasterMode,
      liveSteps,
      presenterView,
      presenterDegraded,
      lastDryRun,
      attachments,
      setAttachments,
      uploadingAttachments,
      useKnowledge,
      setUseKnowledge,
      uploadFiles,
      pickAttachments,
      sendMessage,
      stopStreaming,
      clearQueue,
      rollbackToTurn,
      pendingConfirm,
      submitConfirm,
      pendingAsk,
      submitAsk,
      pendingPlan,
      submitPlan,
      approvalHistory,
      interviewMode,
      setInterviewMode,
      interview,
      startInterview,
      answerInterview,
      justDoItInterview,
      confirmInterviewPlan,
      dismissInterview,
    }),
    [
      entries,
      busy,
      streamingSessionId,
      streamingSessionIds,
      queuedCount,
      queuedPreview,
      steered,
      masterMode,
      masterModeLocked,
      setMasterMode,
      liveSteps,
      presenterView,
      presenterDegraded,
      lastDryRun,
      attachments,
      uploadingAttachments,
      useKnowledge,
      uploadFiles,
      pickAttachments,
      sendMessage,
      stopStreaming,
      clearQueue,
      rollbackToTurn,
      pendingConfirm,
      submitConfirm,
      pendingAsk,
      submitAsk,
      pendingPlan,
      submitPlan,
      approvalHistory,
      interviewMode,
      setInterviewMode,
      interview,
      startInterview,
      answerInterview,
      justDoItInterview,
      confirmInterviewPlan,
      dismissInterview,
    ]
  );

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChatStore(): ChatContextValue {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error('useChatStore must be used within ChatProvider');
  return ctx;
}
