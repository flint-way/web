import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { extractToolFileTarget, toolBrief } from '@/lib/utils';
import { describeDryRunPhase, mapHistoryMessages, readStoredJSON } from './helpers';
import { useUIStore } from './uiStore';
import { useWorkbenchStore } from './workbenchStore';
import type {
  ApprovalRecord,
  AskUserPayload,
  AssistantTurnData,
  Attachment,
  ChatEntry,
  ConfirmPayload,
  CostEventData,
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
  const { insertIntoComposer, restoreToComposer, setActiveView } = useUIStore();
  const {
    caps,
    callNative,
    hostAvailableRef,
    workdir,
    currentSessionId,
    currentModel,
    loadSessions,
    loadChanges,
    loadFileTree,
    loadWorkspaceFiles,
    changeWorkspace,
    refreshMetrics,
    setMetrics,
    setContextTokens,
    setMaxContextTokens,
    setPermissionModeState,
    setFastL1Granted,
    setSessionAllowed,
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
        const key = currentSessionIdRef.current || '__default__';
        streamsRef.current.get(key)?.abort.abort();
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
    const key = currentSessionIdRef.current || '__default__';
    followUpQueuesRef.current.delete(key);
    streamsRef.current.get(key)?.abort.abort();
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
          case 'fs_changed':
            void loadChanges();
            void loadFileTree();
            void loadWorkspaceFiles();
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
          case 'confirm': {
            const cp = payload as unknown as ConfirmPayload;
            if (cp.permission_mode) setPermissionModeState(cp.permission_mode);
            if (typeof cp.fast_l1_granted === 'boolean') setFastL1Granted(cp.fast_l1_granted);
            setPendingConfirm(cp);
            if (hostAvailableRef.current) {
              void api.nativeCall('tray.status', { tooltip: `Flintway · 等待审批 (${cp.name})` });
              if (document.hidden || !document.hasFocus()) {
                void api.nativeCall('notify.send', {
                  title: 'Flintway 需要你的审批',
                  body: `工具 ${cp.name} 等待确认执行`,
                });
              }
            }
            break;
          }
          case 'ask_user': {
            const askPayload = payload as unknown as AskUserPayload;
            state.pendingAsk = askPayload;
            if ((currentSessionIdRef.current || '__default__') === streamKey) {
              setPendingAsk(askPayload);
            }
            if (hostAvailableRef.current && (document.hidden || !document.hasFocus())) {
              void api.nativeCall('notify.send', {
                title: 'Flintway 向你提问',
                body: '请回到窗口选择或输入回答',
              });
            }
            break;
          }
          case 'plan':
            if (payload.phase === 'approval_required' && payload.plan_id) {
              setPendingPlan(payload as unknown as PlanApprovalPayload);
              if (hostAvailableRef.current && (document.hidden || !document.hasFocus())) {
                void api.nativeCall('notify.send', {
                  title: 'Flintway 规划待审批',
                  body: '请确认实施计划后继续执行',
                });
              }
            }
            break;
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
            if (hostAvailableRef.current) {
              void api.nativeCall('tray.status', { tooltip: 'Flintway' });
            }
            break;
          case 'done':
            updateTurn(activeTurnId, (t) => ({
              ...t,
              status: t.status === 'error' ? 'error' : 'done',
              finishedAt: Date.now(),
            }));
            if (hostAvailableRef.current) {
              void api.nativeCall('tray.status', { tooltip: 'Flintway' });
              if (document.hidden || !document.hasFocus()) {
                void api.nativeCall('notify.send', {
                  title: 'Flintway 任务已完成',
                  body: '点击查看执行结果',
                });
              }
            }
            break;
        }
      };

      try {
        const res = await fetch('/api/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: text,
            attachments: atts,
            use_knowledge: useKnowledge,
            session_id: streamSid || undefined,
          }),
          signal: ctrl.signal,
        });
        if (!res.ok) {
          throw new Error((await res.text()) || `HTTP ${res.status}`);
        }
        const reader = res.body?.getReader();
        if (!reader) throw new Error('浏览器不支持流式响应');
        const decoder = new TextDecoder('utf-8');
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const blocks = buf.split('\n\n');
          buf = blocks.pop() || '';
          for (const block of blocks) {
            let eventName = 'message';
            const dataLines: string[] = [];
            for (const line of block.split('\n')) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (dataLines.length > 0) dispatchEvent(eventName, dataLines.join('\n'));
          }
        }
        updateTurn(activeTurnId, (t) => ({
          ...t,
          status: t.status === 'streaming' ? 'done' : t.status,
          finishedAt: t.finishedAt || Date.now(),
        }));
      } catch (e) {
        const err = e as Error;
        if (err.name === 'AbortError') {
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
      hostAvailableRef,
      loadChanges,
      loadFileTree,
      loadSessions,
      loadWorkspaceFiles,
      persistMasterMode,
      setActiveView,
      setContextTokens,
      setFastL1Granted,
      setMaxContextTokens,
      setMetrics,
      setPermissionModeState,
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
    async (approved: boolean, alwaysAllow = false, fastAllow = false, reason = '') => {
      if (!pendingConfirm) return;
      const toolName = pendingConfirm.name;
      const confirmId = pendingConfirm.confirm_id;
      setPendingConfirm(null);
      try {
        const res = await api.submitConfirm({
          confirm_id: confirmId,
          approved,
          reason,
          always_allow: alwaysAllow,
          fast_allow: fastAllow,
        });
        if (res.session_allowed) setSessionAllowed(res.session_allowed);
        if (typeof res.fast_l1_granted === 'boolean') {
          setFastL1Granted(res.fast_l1_granted);
          if (res.fast_l1_applied) toast.success('已放行本会话全部非高危操作');
        }
        setApprovalHistory((prev) => {
          const next: ApprovalRecord[] = [
            {
              tool: toolName || '未命名工具',
              approved,
              always: alwaysAllow || fastAllow,
              reason,
              at: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
            },
            ...prev,
          ].slice(0, 12);
          localStorage.setItem('flintway_approvals', JSON.stringify(next));
          return next;
        });
      } catch (e) {
        toast.error('审批提交失败: ' + (e as Error).message);
      }
    },
    [pendingConfirm, setFastL1Granted, setSessionAllowed]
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
      if (!pendingPlan) return;
      const planId = pendingPlan.plan_id;
      setPendingPlan(null);
      try {
        await api.submitPlanApproval(planId, approved, feedback);
      } catch (e) {
        toast.error('提交规划审批失败: ' + (e as Error).message);
      }
    },
    [pendingPlan]
  );

  const workdirRef = useRef(workdir);
  workdirRef.current = workdir;
  useEffect(() => {
    const es = new EventSource('/api/native/events');
    es.addEventListener('fs_changed', () => {
      void loadChanges();
      void loadFileTree();
      void loadWorkspaceFiles();
    });
    es.addEventListener('dryrun', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data || '{}') as DryRunEventData;
        setLastDryRun(payload);
        const notice: ChatEntry = {
          kind: 'dryrun',
          data: {
            id: `dr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            event: payload,
            at: Date.now(),
          },
        };
        updateEntries((prev) => [...prev, notice]);
        if (payload.phase === 'committing' || payload.phase === 'staged') {
          toast.message('预演：' + describeDryRunPhase(payload));
        } else if (payload.phase === 'committed' || (payload.phase === 'verify' && payload.verify?.ok)) {
          toast.success('预演提交已通过验证并写入');
        } else if (payload.phase === 'rollback') {
          toast.error(
            `预演提交验证失败，已回滚 ${payload.rollback_details?.length ?? 0} 个文件` +
              (payload.rollback_errors?.length ? `（${payload.rollback_errors.length} 项回滚出错）` : '')
          );
        } else if (payload.phase === 'verify' && !payload.verify?.ok) {
          toast.warning(
            '预演提交验证失败：' +
              (payload.verify?.err || payload.verify?.output?.slice(0, 120) || 'exit ' + payload.verify?.exit_code)
          );
        }
        void loadChanges();
        void loadFileTree();
      } catch {
        // ignore
      }
    });
    es.addEventListener('cost', (ev) => {
      try {
        const c = JSON.parse((ev as MessageEvent).data || '{}') as CostEventData;
        if (c.phase === 'soft_limit') {
          toast.warning(`成本提醒：会话已用 $${c.session_cost.toFixed(4)}，超过软限 $${(c.soft_limit || 0).toFixed(4)}`);
        } else if (c.phase === 'hard_limit') {
          toast.error(`成本硬限：会话已用 $${c.session_cost.toFixed(4)} ≥ $${(c.hard_limit || 0).toFixed(4)}，下一轮将被拒绝`);
        } else if (c.phase === 'per_run') {
          toast.error(`本次 Run 成本超限：$${c.run_cost.toFixed(4)} ≥ $${(c.per_run_limit || 0).toFixed(4)}`);
        }
        if (c.unmapped) {
          toast.warning(`模型 ${c.model ?? ''} 无价目，成本按 0 计；请在 ~/.flintway/pricing.json 添加`);
        }
        void refreshMetrics();
      } catch {
        // ignore
      }
    });
    es.addEventListener('file_drop', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data || '{}') as {
          paths?: string[];
          is_dir?: boolean;
        };
        const paths = data.paths || [];
        if (!paths.length) return;
        if (data.is_dir && paths.length === 1) {
          void changeWorkspace(paths[0]);
          return;
        }
        const wd = workdirRef.current.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        const refs = paths
          .map((p) => {
            const norm = p.replace(/\\/g, '/');
            if (wd && norm.toLowerCase().startsWith(wd + '/')) {
              return `@${norm.slice(wd.length + 1)}`;
            }
            return `@${norm}`;
          })
          .join(' ');
        insertIntoComposer(refs + ' ');
        toast.success(`已零拷贝引用 ${paths.length} 个本地路径`);
      } catch {
        // ignore
      }
    });
    return () => es.close();
  }, [loadChanges, loadFileTree, loadWorkspaceFiles, changeWorkspace, insertIntoComposer, refreshMetrics]);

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
