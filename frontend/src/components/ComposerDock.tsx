import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  ChevronUp,
  Clock,
  CornerDownLeft,
  FileText,
  Loader2,
  MessagesSquare,
  Square,
  X,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { extractClipboardFiles, isImageAttachment } from '@flint-way/utils';
import { useFlintway } from '@/store/useFlintwayStore';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { IconAttach, IconKnowledge } from '@/assets/icons';
import { cn } from '@/lib/utils';

export function ComposerDock({ centered = false }: { centered?: boolean } = {}) {
  const {
    attachments,
    setAttachments,
    uploadingAttachments,
    uploadFiles,
    pickAttachments,
    busy,
    queuedCount,
    queuedPreview,
    steered,
    masterMode,
    masterModeLocked,
    setMasterMode,
    pendingAsk,
    interviewMode,
    setInterviewMode,
    interview,
    clearQueue,
    sendMessage,
    stopStreaming,
    useKnowledge,
    setUseKnowledge,
    setActiveView,
    openWorkbenchTab,
    createSession,
    currentSessionId,
    currentModel,
    models,
    modelsData,
    switchModel,
    composerDraftInsert,
    composerRestore,
  } = useFlintway();

  const [input, setInput] = useState('');
  const [modelOpen, setModelOpen] = useState(false);
  const [customModel, setCustomModel] = useState('');
  const [mentionIdx, setMentionIdx] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const draftsRef = useRef<Record<string, string>>({});
  const prevSessionRef = useRef<string>(currentSessionId);
  const currentSessionIdRef = useRef<string>(currentSessionId);
  currentSessionIdRef.current = currentSessionId;
  const lastRestoreSeqRef = useRef<number>(0);
  const inputRef = useRef<string>('');
  inputRef.current = input;

  // 按会话自动保留并恢复草稿，切换会话时自动聚焦输入框
  useEffect(() => {
    const prevId = prevSessionRef.current;
    if (prevId !== currentSessionId) {
      if (prevId) draftsRef.current[prevId] = inputRef.current;
      prevSessionRef.current = currentSessionId;
      const restored = (currentSessionId && draftsRef.current[currentSessionId]) || '';
      setInput(restored);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(restored.length, restored.length);
        }
      });
    }
  }, [currentSessionId]);

  const slashCommands = useMemo(
    () => [
      {
        name: '/kb',
        desc: '开启优先查知识库并打开右侧知识库面板',
        run: () => {
          setUseKnowledge(true);
          openWorkbenchTab('knowledge');
          toast.success('已开启「优先查知识库」');
        },
      },
      {
        name: '/web',
        desc: '联网搜索最新资料并结构化汇总',
        template: '请联网搜索并整理以下问题：',
      },
      {
        name: '/mermaid',
        desc: '生成 Mermaid 流程图 / 架构图并在右侧预览',
        template: '请用 Mermaid 图表直观展示以下内容：',
      },
      {
        name: '/new',
        desc: '一键新建空白对话',
        run: () => void createSession(''),
      },
      {
        name: '/clear',
        desc: '清空当前草稿与待发送附件',
        run: () => {
          setAttachments([]);
          toast.info('已清空当前草稿与附件');
        },
      },
    ],
    [setUseKnowledge, openWorkbenchTab, createSession, setAttachments]
  );

  // External insertion (quick pills / prompt helpers)
  useEffect(() => {
    if (!composerDraftInsert) return;
    setInput((prev) => {
      const next = prev ? `${prev} ${composerDraftInsert.text}` : composerDraftInsert.text;
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(next.length, next.length);
        }
      });
      return next;
    });
  }, [composerDraftInsert]);

  // 回退消息仅消费一次（按 seq 去重），避免切换或新建对话时把旧回退内容带入新会话
  useEffect(() => {
    if (!composerRestore || composerRestore.seq === lastRestoreSeqRef.current) return;
    lastRestoreSeqRef.current = composerRestore.seq;
    const next = composerRestore.text;
    setInput(next);
    const sid = currentSessionIdRef.current;
    if (sid) draftsRef.current[sid] = next;
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(next.length, next.length);
        el.style.height = 'auto';
        el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
      }
    });
  }, [composerRestore]);

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  // Compute Web slash autocomplete matches
  const mentionState = useMemo(() => {
    const slashMatch = input.match(/^\/([^\s]*)$/);
    if (slashMatch) {
      const q = slashMatch[1].toLowerCase();
      const items = slashCommands
        .filter((c) => c.name.toLowerCase().includes(q) || c.desc.toLowerCase().includes(q))
        .map((c) => ({ kind: 'slash' as const, label: c.name, desc: c.desc, cmd: c }));
      return items.length ? { mode: 'slash' as const, items } : null;
    }
    return null;
  }, [input, slashCommands]);

  useEffect(() => {
    setMentionIdx(0);
  }, [mentionState?.mode, mentionState?.items.length]);

  const executeSlash = (cmd: (typeof slashCommands)[number]) => {
    if ('template' in cmd && cmd.template) {
      setInput(cmd.template);
      requestAnimationFrame(() => textareaRef.current?.focus());
      return;
    }
    setInput('');
    if ('run' in cmd && cmd.run) cmd.run();
  };

  const applyMention = (idx: number) => {
    if (!mentionState) return;
    const item = mentionState.items[idx];
    if (!item) return;
    executeSlash(item.cmd);
  };

  const canSend = (Boolean(input.trim()) || attachments.length > 0) && !uploadingAttachments;

  const handleSend = () => {
    if (!canSend) return;
    const trimmed = input.trim();
    if (trimmed) {
      const exactSlash = slashCommands.find((c) => c.name === trimmed);
      if (exactSlash) {
        executeSlash(exactSlash);
        return;
      }
    }
    setInput('');
    if (currentSessionId) draftsRef.current[currentSessionId] = '';
    void sendMessage(trimmed);
  };

  return (
    <div
      className={
        centered
          ? 'w-full'
          : 'shrink-0 bg-gradient-to-t from-[var(--bg-base)] via-[var(--bg-base)] to-transparent px-4 pb-4 pt-2'
      }
    >
      <div className={centered ? 'relative w-full' : 'relative mx-auto max-w-[760px]'}>
        {/* Steer / Follow-up Queue Strip */}
        {queuedCount > 0 && (
          <div className="fw-msg-in mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3 py-1.5 text-xs text-[var(--accent-hover)]">
            <div className="flex min-w-0 items-center gap-2">
              <span className="fw-breathe-dot h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" />
              <span className="truncate">
                {masterMode
                  ? steered
                    ? queuedPreview
                      ? `主人模式已插话「${queuedPreview}」· 正在打断当前步骤并转向…`
                      : queuedCount > 1
                      ? `主人模式已发送 ${queuedCount} 条插话，正在打断并转向…`
                      : '主人模式已发送插话，正在打断当前步骤并转向…'
                    : queuedPreview
                    ? `主人模式已插入「${queuedPreview}」· 将在当前步骤后注入`
                    : `主人模式已插入 ${queuedCount} 条消息`
                  : queuedPreview
                  ? queuedCount > 1
                    ? `已排队 ${queuedCount} 条消息（下一条：「${queuedPreview}」）· 等当前回复完成后自动发送`
                    : `已排队「${queuedPreview}」· 等当前回复完成后自动发送`
                  : `已排队 ${queuedCount} 条消息 · 等当前回复完成后自动发送`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void clearQueue()}
              className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              撤销
            </button>
          </div>
        )}

        {/* @file / /slash Autocomplete Popover */}
        {mentionState && (
          <div className="fw-popover-anim mb-1.5 max-h-56 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 shadow-xl">
            {mentionState.items.map((item, i) => (
              <button
                key={item.label}
                type="button"
                onMouseEnter={() => setMentionIdx(i)}
                onClick={() => applyMention(i)}
                className={cn(
                  'flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer',
                  i === mentionIdx
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                )}
              >
                <span className="font-mono font-medium">{item.label}</span>
                <span className="truncate text-[11px] text-[var(--text-muted)]">{item.desc}</span>
              </button>
            ))}
          </div>
        )}

        {/* Main Composer Box */}
        <div
          className={cn(
            'rounded-[20px] border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-[var(--shadow-composer)] transition-all duration-200 focus-within:border-[var(--accent)]/45 focus-within:ring-2 focus-within:ring-[var(--accent)]/10',
            centered ? 'p-4' : 'px-3.5 py-3'
          )}
        >
          {/* Attachment Strip */}
          {(attachments.length > 0 || uploadingAttachments) && (
            <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1">
              {attachments.map((att, idx) => {
                const isImg = isImageAttachment(att) && Boolean(att.url);
                return (
                  <div
                    key={idx}
                    className="flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
                  >
                    {isImg ? (
                      <img
                        src={att.url}
                        alt={att.name || 'image'}
                        className="h-7 w-7 rounded object-cover border border-[var(--border-subtle)]"
                      />
                    ) : (
                      <FileText className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                    )}
                    <span className="max-w-[140px] truncate">{att.name || '附件'}</span>
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded hover:text-[var(--danger)] cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
              {uploadingAttachments && (
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent)]/30 bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] text-[var(--accent-hover)]">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>上传附件中…</span>
                </div>
              )}
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={centered ? 2 : 1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => {
              const { files, rejected } = extractClipboardFiles(e.clipboardData, {
                maxFileSizeBytes: 20 * 1024 * 1024,
              });
              if (files.length > 0) {
                e.preventDefault();
                void uploadFiles(files);
              }
              if (rejected.length > 0) {
                toast.error(`有 ${rejected.length} 个粘贴文件超过 20MB 限制，已跳过`);
              }
            }}
            onKeyDown={(e) => {
              if (mentionState) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setMentionIdx((i) => (i + 1) % mentionState.items.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setMentionIdx((i) => (i - 1 + mentionState.items.length) % mentionState.items.length);
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  applyMention(mentionIdx);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setInput('');
                  return;
                }
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder={
              pendingAsk
                ? '上方有待你确认的问题，提交回答后将在当前回复中继续…'
                : interview
                ? '访谈进行中：请在上方卡片里回答，或点「直接做」跳过提问…'
                : busy
                ? masterMode
                  ? '生成中：直接输入即可插话打断并转向，或点击右侧「停止」'
                  : '生成中：现在发送将排队等待；想立即改向可点右侧「停止」后重发'
                : interviewMode
                ? '先问清再做：描述你的目标，我会逐个确认关键决策，再出实施计划…'
                : '输入问题…（Ctrl+V 粘贴图片 · 拖拽上传文档 · / 快捷命令）'
            }
            className="w-full resize-none bg-transparent px-2 py-1 text-[14.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />

          <div className="mt-2 flex items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void pickAttachments()}
                title="上传文档（PDF / Markdown / TXT）或图片"
                className="group inline-flex h-8 w-8 items-center justify-center rounded-xl text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <IconAttach className="fw-icon-pop h-4 w-4" />
              </button>

              {/* Model Picker */}
              <Popover open={modelOpen} onOpenChange={setModelOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="inline-flex h-7 max-w-[200px] items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <span
                      className={cn(
                        'h-1.5 w-1.5 shrink-0 rounded-full',
                        currentModel ? 'bg-emerald-500' : 'bg-[var(--accent)]'
                      )}
                    />
                    <span className="truncate">{currentModel || '未配置模型'}</span>
                    <ChevronUp className="h-3 w-3 shrink-0 opacity-60" />
                  </button>
                </PopoverTrigger>
                <PopoverContent side="top" className="w-64 p-1.5">
                  <div className="px-2 py-1 text-[10px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                    切换模型
                  </div>
                  <div className="max-h-56 overflow-y-auto space-y-1.5">
                    {(modelsData.groups || []).map((g) => (
                      <div key={g.id} className="space-y-0.5">
                        <div className="px-2 pt-1 text-[10px] font-semibold text-[var(--text-muted)]">
                          {g.name}
                        </div>
                        {(g.models || []).map((m) => (
                          <button
                            key={`${g.id}:${m}`}
                            type="button"
                            onClick={() => {
                              void switchModel(m);
                              setModelOpen(false);
                            }}
                            className={cn(
                              'flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs cursor-pointer',
                              m === currentModel
                                ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)] font-medium'
                                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                            )}
                          >
                            <span className="truncate">{m}</span>
                            {m === currentModel && <Check className="h-3.5 w-3.5 shrink-0" />}
                          </button>
                        ))}
                      </div>
                    ))}
                    {(() => {
                      const grouped = new Set((modelsData.groups || []).flatMap((g) => g.models || []));
                      const rest = models.filter((m) => !grouped.has(m));
                      if (!rest.length) return null;
                      return (
                        <div className="space-y-0.5">
                          {(modelsData.groups || []).length > 0 && (
                            <div className="px-2 pt-1 text-[10px] font-semibold text-[var(--text-muted)]">
                              默认端点
                            </div>
                          )}
                          {rest.map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => {
                                void switchModel(m);
                                setModelOpen(false);
                              }}
                              className={cn(
                                'flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs cursor-pointer',
                                m === currentModel
                                  ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)] font-medium'
                                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                              )}
                            >
                              <span className="truncate">{m}</span>
                              {m === currentModel && <Check className="h-3.5 w-3.5 shrink-0" />}
                            </button>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                  <div className="mt-1.5 space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5">
                    <Input
                      value={customModel}
                      onChange={(e) => setCustomModel(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && customModel.trim()) {
                          e.preventDefault();
                          void switchModel(customModel.trim());
                          setCustomModel('');
                          setModelOpen(false);
                        }
                      }}
                      placeholder="输入模型名回车…"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setModelOpen(false);
                        setActiveView('models');
                      }}
                      className="flex w-full items-center justify-center rounded-lg px-2 py-1.5 text-xs font-medium text-[var(--accent-hover)] transition-colors hover:bg-[var(--accent-soft)] cursor-pointer"
                    >
                      管理模型服务商配置…
                    </button>
                  </div>
                </PopoverContent>
              </Popover>

              {/* Priority Knowledge Base Toggle */}
              <button
                type="button"
                onClick={() => setUseKnowledge((v) => !v)}
                onDoubleClick={() => openWorkbenchTab('knowledge')}
                title={
                  useKnowledge
                    ? '已开启：本轮提问将强制优先检索并注入全局知识库（点击关闭，双击打开知识库面板）'
                    : '默认关闭：由助手按需自动检索知识库（点击开启强制优先参考知识库）'
                }
                className={cn(
                  'group inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors cursor-pointer',
                  useKnowledge
                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                )}
              >
                <IconKnowledge className={cn('fw-icon-pop h-3.5 w-3.5 shrink-0', useKnowledge ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]')} />
                <span className="hidden sm:inline">{useKnowledge ? '优先查知识库' : '知识库'}</span>
              </button>

              {/* Per-Session Master Mode Toggle (首轮可选，发出后整轮对话锁定) */}
              <button
                type="button"
                disabled={masterModeLocked}
                onClick={() => setMasterMode(!masterMode)}
                title={
                  masterModeLocked
                    ? masterMode
                      ? '本对话已锁定开启「主人模式」：回复中发消息会立即打断并转向（新开对话可重新选择）'
                      : '本对话已锁定「排队模式」：回复中发消息会自动排队，等当前回复完成后发送（新开对话可重新选择）'
                    : masterMode
                    ? '已开启「主人模式」：发出第一条消息后本对话将一直生效，中途发消息可立即打断转向（点击切换回默认排队）'
                    : '默认「排队模式」：回复未完成时发消息会排队等待；点击可在发出第一条消息前开启「主人模式」'
                }
                className={cn(
                  'group inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors',
                  masterModeLocked ? 'cursor-default opacity-80' : 'cursor-pointer',
                  masterMode
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                )}
              >
                {masterMode ? (
                  <Zap className="fw-icon-pop h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                ) : (
                  <Clock className="fw-icon-pop h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                )}
                <span className="hidden sm:inline">
                  {masterMode ? '主人模式' : masterModeLocked ? '排队模式' : '主人模式'}
                </span>
              </button>

              {/* 先问清再做（反问式需求摸底）开关 */}
              <button
                type="button"
                onClick={() => setInterviewMode(!interviewMode)}
                title={
                  interviewMode
                    ? '已开启「先问清再做」：发送后先逐个确认关键决策、生成实施计划，确认后再执行（点击关闭，恢复直接发送）'
                    : '开启「先问清再做」：适合不熟悉的领域，发送后先反问摸清需求再出计划，不直接开干'
                }
                className={cn(
                  'group inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors cursor-pointer',
                  interviewMode
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-hover)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                )}
              >
                <MessagesSquare
                  className={cn(
                    'fw-icon-pop h-3.5 w-3.5 shrink-0',
                    interviewMode ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                  )}
                />
                <span className="hidden sm:inline">先问清再做</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {busy && (
                <button
                  type="button"
                  onClick={stopStreaming}
                  title="停止生成（也可直接在输入框打字插话改向）"
                  className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--danger)]/12 px-3 text-xs font-medium text-[var(--danger)] transition-colors hover:bg-[var(--danger)]/20 cursor-pointer"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  <span>停止</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleSend}
                disabled={!canSend}
                title={
                  uploadingAttachments
                    ? '附件上传中…'
                    : busy
                    ? masterMode
                      ? '插话改向：立即打断当前步骤并转向 (Enter)'
                      : '排队等待：当前回复完成后自动发送 (Enter)'
                    : interviewMode && !interview
                    ? '开始访谈：先问清关键决策再出计划 (Enter)'
                    : '发送 (Enter)'
                }
                className={cn(
                  'inline-flex h-8 items-center justify-center rounded-full shadow-xs transition-all active:scale-95 disabled:bg-[var(--bg-muted)] disabled:text-[var(--text-muted)] disabled:shadow-none cursor-pointer',
                  busy && canSend
                    ? 'gap-1 bg-[var(--accent)] px-3 text-xs font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]'
                    : 'w-8 bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]'
                )}
              >
                {busy && canSend ? (
                  masterMode ? (
                    <>
                      <CornerDownLeft className="h-3.5 w-3.5" />
                      <span>插话</span>
                    </>
                  ) : (
                    <>
                      <Clock className="h-3.5 w-3.5" />
                      <span>排队</span>
                    </>
                  )
                ) : (
                  <ArrowUp className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
