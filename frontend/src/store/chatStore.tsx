import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { extractToolFileTarget, toolBrief } from '@/lib/utils';
import { mapHistoryMessages, readStoredJSON } from './helpers';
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
  LiveStep,
  MetricsData,
  PlanApprovalPayload,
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
}

const MASTER_MODE_STORAGE_KEY = 'flintway_master_mode_map';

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
  liveSteps: LiveStep[];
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
  const [liveSteps, setLiveSteps] = useState<LiveStep[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploadingAttachments, setUploadingAttachments] = useState(false);
  const [useKnowledge, setUseKnowledge] = useState<boolean>(false);
  const [masterModeMap, setMasterModeMap] = useState<Record<string, boolean>>(() =>
    readStoredJSON<Record<string, boolean>>(MASTER_MODE_STORAGE_KEY, {})
  );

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
    setStreamingSessionIds(Array.from(streamsRef.current.keys()));
  }, []);

  useEffect(() => {
    const key = currentSessionId || '__default__';
    setAttachments([]);
    const active = streamsRef.current.get(key);
    if (active) {
      updateEntries(active.entries);
      setPendingAsk(active.pendingAsk);
      setQueuedCount(active.queuedCount);
      setQueuedPreview(active.queuedPreview);
      setSteered(active.steered);
    } else {
      setPendingAsk(null);
      setQueuedCount(0);
      setQueuedPreview('');
      setSteered(false);
    }
  }, [currentSessionId, updateEntries]);

  const loadSessionMessages = useCallback(async (id: string) => {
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
      return;
    }
    setPendingAsk(null);
    setQueuedCount(0);
    setQueuedPreview('');
    setSteered(false);
    try {
      const data = await api.getSessionMessages(id);
      if ((currentSessionIdRef.current || '__default__') !== key) return;
      if (streamsRef.current.has(key)) return;
      updateEntries(mapHistoryMessages(data.messages || []));
    } catch {
      if ((currentSessionIdRef.current || '__default__') === key && !streamsRef.current.has(key)) {
        updateEntries([]);
      }
    }
  }, [updateEntries]);

  useEffect(() => {
    registerChatBridge({
      setEntries: updateEntries,
      clearLiveSteps: () => setLiveSteps([]),
      isBusy: () => streamsRef.current.has(currentSessionIdRef.current || '__default__'),
      stopStreaming: () => {
        const sid = currentSessionIdRef.current;
        const key = sid || '__default__';
        followUpQueuesRef.current.delete(key);
        streamsRef.current.get(key)?.abort.abort();
        void api.stopChatStream(sid || undefined);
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
    void api.stopChatStream(sid || undefined);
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

      if (existingStream) {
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

      const initialEntries = internal ? internal.seedEntries : entriesRef.current;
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
      }

      const applyStreamEntries = (updater: (prev: ChatEntry[]) => ChatEntry[]) => {
        const next = updater(state.entries);
        state.entries = next;
        if ((currentSessionIdRef.current || '__default__') === streamKey) {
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
            if (Array.isArray(payload.steps) && (currentSessionIdRef.current || '__default__') === streamKey) {
              setLiveSteps(payload.steps as LiveStep[]);
            }
            break;
          case 'injected': {
            const msg = typeof payload.message === 'string' ? payload.message : '';
            const injAtts = (payload.attachments as Attachment[]) || [];
            const finishedId = activeTurnId;
            const nextTurnId = `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            activeTurnId = nextTurnId;
            turnIdx += 1;
            const injectedTurnIdx = turnIdx;
            state.queuedCount = Math.max(0, state.queuedCount - 1);
            if (state.queuedCount === 0) state.queuedPreview = '';
            if ((currentSessionIdRef.current || '__default__') === streamKey) {
              setQueuedCount(state.queuedCount);
              setQueuedPreview(state.queuedPreview);
            }
            applyStreamEntries((prev) => [
              ...prev.map((item) =>
                item.kind === 'assistant' && item.data.id === finishedId
                  ? {
                      kind: 'assistant' as const,
                      data: { ...item.data, status: 'done' as const, finishedAt: Date.now() },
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
          case 'done':
            updateTurn(activeTurnId, (t) => ({
              ...t,
              status: payload.aborted
                ? 'aborted'
                : t.status === 'error'
                ? 'error'
                : 'done',
              finishedAt: Date.now(),
            }));
            break;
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
        streamsRef.current.delete(streamKey);
        syncStreamingIds();
        let nextQueued: QueuedFollowUp | undefined;
        const q = followUpQueuesRef.current.get(streamKey);
        if (q && q.length > 0) {
          nextQueued = q.shift();
          if (q.length === 0) followUpQueuesRef.current.delete(streamKey);
        }
        if ((currentSessionIdRef.current || '__default__') === streamKey) {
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

  const sendMessage = useCallback(
    (overrideText?: string, overrideAttachments?: Attachment[]) => dispatchSend(overrideText, overrideAttachments),
    [dispatchSend]
  );

  const submitConfirm = useCallback(
    async (_approved: boolean, _alwaysAllow = false, _fastAllow = false, _reason = '') => {
      setPendingConfirm(null);
    },
    []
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
    async (_approved: boolean, _feedback: string) => {
      setPendingPlan(null);
    },
    []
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
    ]
  );

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChatStore(): ChatContextValue {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error('useChatStore must be used within ChatProvider');
  return ctx;
}
