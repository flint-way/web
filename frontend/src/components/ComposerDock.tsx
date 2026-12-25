import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronUp,
  ClipboardPaste,
  Eye,
  FileText,
  Paperclip,
  Shield,
  ShieldAlert,
  Square,
  X,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { extractClipboardFiles, isImageAttachment } from '@flint-way/utils';
import { useFlintway } from '@/store/useFlintwayStore';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn, formatMaybeJSON } from '@/lib/utils';
import type { PermissionMode } from '@/lib/types';

const PERM_OPTIONS: Array<{
  mode: PermissionMode;
  label: string;
  desc: string;
  icon: React.ReactNode;
}> = [
  {
    mode: 'readonly',
    label: '只读模式',
    desc: '仅阅读与规划，不写文件、不执行命令',
    icon: <Eye className="h-3.5 w-3.5" />,
  },
  {
    mode: 'ask',
    label: '审批模式',
    desc: '高风险操作执行前先弹窗确认',
    icon: <Shield className="h-3.5 w-3.5" />,
  },
  {
    mode: 'fast',
    label: '快速模式',
    desc: '首次确认后，本会话自动放行非高危操作',
    icon: <Zap className="h-3.5 w-3.5" />,
  },
  {
    mode: 'auto',
    label: '自动模式',
    desc: '工具调用直接放行，无需确认',
    icon: <Zap className="h-3.5 w-3.5 text-amber-400" />,
  },
];

function ConfirmCard() {
  const { pendingConfirm, submitConfirm, permissionMode, fastL1Granted } = useFlintway();
  const [denyReason, setDenyReason] = useState('');

  if (!pendingConfirm) return null;
  const isL2 = pendingConfirm.tier === 'L2_CRITICAL';
  const isFast = permissionMode === 'fast';

  return (
    <div
      className={cn(
        'mb-2 rounded-xl border bg-[var(--bg-surface)] p-3 shadow-lg',
        isL2 ? 'border-red-500/45' : 'border-amber-500/40'
      )}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-semibold text-amber-400">
          <ShieldAlert className="h-3 w-3" /> 需要审批
        </span>
        <code className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
          {pendingConfirm.name}
        </code>
        {pendingConfirm.tier_label && (
          <span
            className={cn(
              'rounded px-1.5 py-0.5 text-[10px] font-semibold',
              isL2 ? 'bg-red-500/20 text-red-400' : 'bg-amber-500/15 text-amber-300'
            )}
          >
            {pendingConfirm.tier_label}
          </span>
        )}
        <span className="text-[11px] text-[var(--text-muted)]">
          {isL2
            ? '极高危操作 · 必须逐次确认'
            : isFast
            ? '快速模式：确认后本会话非高危自动放行'
            : '确认后执行'}
        </span>
      </div>
      {pendingConfirm.reason && (
        <div className="mt-1.5 text-[11px] text-[var(--text-secondary)]">
          风控判定：{pendingConfirm.reason}
        </div>
      )}
      <pre className="mt-2 max-h-36 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2 font-mono text-[11px] text-[var(--text-secondary)]">
        {formatMaybeJSON(pendingConfirm.arguments || '{}')}
      </pre>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <Input
          value={denyReason}
          onChange={(e) => setDenyReason(e.target.value)}
          placeholder="拒绝原因（可选）"
          className="h-7 flex-1 min-w-[160px]"
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="destructive"
            size="sm"
            onClick={() => void submitConfirm(false, false, false, denyReason.trim())}
          >
            拒绝
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void submitConfirm(true, false, false)}
          >
            允许本次
          </Button>
          {isFast && !isL2 && !fastL1Granted && (
            <Button
              variant="secondary"
              size="sm"
              className="border-amber-500/40 text-amber-300"
              onClick={() => void submitConfirm(true, false, true)}
            >
              一键放行全部非高危
            </Button>
          )}
          {!isL2 && (
            <Button size="sm" onClick={() => void submitConfirm(true, true, false)}>
              本会话始终允许
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function AskUserCard() {
  const { pendingAsk, submitAsk } = useFlintway();
  const [selected, setSelected] = useState<Record<number, string[]>>({});
  const [custom, setCustom] = useState<Record<number, string>>({});

  useEffect(() => {
    setSelected({});
    setCustom({});
  }, [pendingAsk?.ask_id]);

  if (!pendingAsk) return null;

  const toggleOpt = (qIdx: number, opt: string, multi?: boolean) => {
    setSelected((prev) => {
      const cur = prev[qIdx] || [];
      if (multi) {
        return {
          ...prev,
          [qIdx]: cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt],
        };
      }
      return { ...prev, [qIdx]: cur.includes(opt) ? [] : [opt] };
    });
  };

  const handleSubmit = (skip: boolean) => {
    const answers: Record<string, string> = {};
    let hasAny = false;
    pendingAsk.questions.forEach((q, idx) => {
      const key = q.question || `问题 ${idx + 1}`;
      if (skip) {
        answers[key] = '跳过，请按合理默认决定';
        return;
      }
      const sel = selected[idx] || [];
      const cus = (custom[idx] || '').trim();
      const combined = cus ? (sel.length ? [...sel, cus].join('、') : cus) : sel.join('、');
      if (combined) hasAny = true;
      answers[key] = combined;
    });
    if (!skip && !hasAny) {
      toast.warning('请至少选择一个选项或填写回答');
      return;
    }
    void submitAsk(answers);
  };

  return (
    <div className="mb-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--bg-surface)] p-3 shadow-lg">
      <div className="mb-2 flex items-center gap-2 text-xs">
        <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--accent-hover)]">
          需要你的确认
        </span>
        <span className="text-[11px] text-[var(--text-muted)]">请选择或输入回答</span>
      </div>
      <div className="space-y-3 max-h-56 overflow-y-auto pr-1">
        {pendingAsk.questions.map((q, qIdx) => (
          <div key={qIdx} className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium text-[var(--text-primary)]">
              <span>{q.question || `问题 ${qIdx + 1}`}</span>
              <span className="text-[10px] text-[var(--text-muted)]">
                {q.multi_select ? '多选' : '单选'}
              </span>
            </div>
            {q.options && q.options.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {q.options.map((opt) => {
                  const isSel = (selected[qIdx] || []).includes(opt);
                  return (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => toggleOpt(qIdx, opt, q.multi_select)}
                      className={cn(
                        'rounded-md border px-2 py-1 text-[11px] transition-colors cursor-pointer',
                        isSel
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-hover)] font-medium'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      {opt}
                    </button>
                  );
                })}
              </div>
            )}
            <Input
              value={custom[qIdx] || ''}
              onChange={(e) => setCustom((p) => ({ ...p, [qIdx]: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleSubmit(false);
                }
              }}
              placeholder={q.options?.length ? '或其他补充说明（可选）' : '请输入你的回答'}
            />
          </div>
        ))}
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={() => handleSubmit(true)}>
          跳过 / 由你决定
        </Button>
        <Button size="sm" onClick={() => handleSubmit(false)}>
          提交回答
        </Button>
      </div>
    </div>
  );
}

function PlanApprovalCard() {
  const { pendingPlan, submitPlan } = useFlintway();
  const [feedback, setFeedback] = useState('');

  if (!pendingPlan) return null;

  return (
    <div className="mb-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--bg-surface)] p-3 shadow-lg">
      <div className="flex items-center gap-2 text-xs">
        <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--accent-hover)]">
          规划审批
        </span>
        <span className="text-[11px] text-[var(--text-muted)]">请确认实施计划后再开始执行</span>
      </div>
      <pre className="mt-2 max-h-44 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] p-2.5 font-mono text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap">
        {pendingPlan.plan}
      </pre>
      <div className="mt-2.5 flex items-center gap-2">
        <Input
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          placeholder="打回时的修改意见（可选）"
          className="flex-1"
        />
        <Button
          variant="destructive"
          size="sm"
          onClick={() => void submitPlan(false, feedback.trim())}
        >
          打回修改
        </Button>
        <Button size="sm" onClick={() => void submitPlan(true, feedback.trim())}>
          批准并执行
        </Button>
      </div>
    </div>
  );
}

export function ComposerDock() {
  const {
    attachments,
    setAttachments,
    uploadFiles,
    pickAttachments,
    busy,
    queuedCount,
    steered,
    clearQueue,
    sendMessage,
    stopStreaming,
    useKnowledge,
    setUseKnowledge,
    openWorkbenchTab,
    createSession,
    currentModel,
    models,
    modelsData,
    switchModel,
    composerDraftInsert,
  } = useFlintway();

  const [input, setInput] = useState('');
  const [modelOpen, setModelOpen] = useState(false);
  const [customModel, setCustomModel] = useState('');
  const [mentionIdx, setMentionIdx] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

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

  // External insertion
  useEffect(() => {
    if (!composerDraftInsert) return;
    setInput((prev) => (prev ? `${prev} ${composerDraftInsert.text}` : composerDraftInsert.text));
    textareaRef.current?.focus();
  }, [composerDraftInsert]);

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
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

  const handleSend = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    const exactSlash = slashCommands.find((c) => c.name === trimmed);
    if (exactSlash) {
      executeSlash(exactSlash);
      return;
    }
    setInput('');
    void sendMessage(trimmed);
  };

  return (
    <div className="shrink-0 bg-[var(--bg-base)] px-4 pb-3 pt-1">
      <div className="relative mx-auto max-w-3xl">
        <ConfirmCard />
        <AskUserCard />
        <PlanApprovalCard />

        {/* Steer Queue Strip */}
        {queuedCount > 0 && (
          <div className="mb-2 flex items-center justify-between rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3 py-1.5 text-xs text-[var(--accent-hover)]">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent)]" />
              <span>
                {steered
                  ? queuedCount > 1
                    ? `已发送 ${queuedCount} 条插话，正在打断当前步骤并转向…`
                    : '已发送插话，正在打断当前步骤并转向…'
                  : `已排队 ${queuedCount} 条插队引导消息，将在当前步骤后注入`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void clearQueue()}
              className="rounded px-2 py-0.5 text-[11px] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              清空
            </button>
          </div>
        )}

        {/* @file / /slash Autocomplete Popover */}
        {mentionState && (
          <div className="mb-1.5 max-h-56 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 shadow-xl">
            {mentionState.items.map((item, i) => (
              <button
                key={item.label}
                type="button"
                onClick={() => applyMention(i)}
                className={cn(
                  'flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs cursor-pointer',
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
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 shadow-sm transition-colors focus-within:border-[var(--accent)]/60">
          {/* Attachment Strip */}
          {attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5 px-1">
              {attachments.map((att, idx) => {
                const isImg = isImageAttachment(att) && Boolean(att.url);
                return (
                  <div
                    key={idx}
                    className="flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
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
            </div>
          )}

          <textarea
            ref={textareaRef}
            rows={1}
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
            placeholder="输入问题…（Ctrl+V 粘贴图片 · 拖拽上传文档 · / 快捷命令）"
            className="w-full resize-none bg-transparent px-2 py-1 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />

          <div className="mt-1.5 flex items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void pickAttachments()}
                title="上传文档（PDF / Markdown / TXT）或图片"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Paperclip className="h-3.5 w-3.5" />
              </button>

              {/* Model Picker */}
              <Popover open={modelOpen} onOpenChange={setModelOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="inline-flex h-7 max-w-[180px] items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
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
                  <div className="mt-1.5 border-t border-[var(--border-subtle)] pt-1.5">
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
                    ? '已开启：本轮提问将自动检索并注入全局知识库（点击关闭，双击打开知识库面板）'
                    : '默认关闭：由模型按需调用 search_knowledge 工具（点击开启强制优先查知识库）'
                }
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors cursor-pointer',
                  useKnowledge
                    ? 'border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent-hover)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                <BookOpen className="h-3 w-3 shrink-0" />
                <span className="hidden sm:inline">{useKnowledge ? '优先查知识库' : '知识库'}</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {busy && (
                <button
                  type="button"
                  onClick={stopStreaming}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-red-500/35 bg-red-500/15 px-2.5 text-xs font-medium text-red-400 hover:bg-red-500/25 cursor-pointer"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  <span>停止</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleSend}
                disabled={!input.trim()}
                title={busy ? '发送插队引导' : '发送'}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-[var(--accent)] text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40 cursor-pointer"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
