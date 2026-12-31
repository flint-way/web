import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  Atom,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Cpu,
  Download,
  ExternalLink,
  FileText,
  Globe,
  ListTodo,
  Loader2,
  Paperclip,
  Pencil,
  Search,
  ShieldAlert,
  Wifi,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { isImageAttachment } from '@flint-way/utils';
import { useFlintway } from '@/store/useFlintwayStore';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import { ComposerDock } from '@/components/ComposerDock';
import { InterviewCard } from '@/components/InterviewCard';
import { ConfirmCard, PlanApprovalCard, ProactiveCard } from '@/components/ApprovalCards';
import {
  deferredQueue,
  flattenSteps,
  refPreview,
  stepProgress,
} from '@/lib/presenter';
import { FlintLogo } from '@/components/FlintLogo';
import {
  heroKnowledgeUrl,
  heroPlanUrl,
  heroResearchUrl,
  heroWriteUrl,
  IconAskUser,
  IconClock,
  IconCopy,
  IconKnowledge,
  IconRetry,
  IconRollback,
  IconWebFetch,
  IconWebSearch,
} from '@/assets/icons';
import { cn, fmtStepDur, formatMaybeJSON, summarizeOutput, toolMeta } from '@/lib/utils';
import type { AssistantTurnData, ToolGroup, UserMessageData } from '@/lib/types';

const HERO_CARDS = [
  {
    title: '联网深研与对比',
    desc: '检索最新资料并用表格梳理差异',
    prompt: '帮我联网搜索并对比以下主题的最新进展，用 Markdown 表格整理核心差异：',
    iconUrl: heroResearchUrl,
  },
  {
    title: '深度写作与润色',
    desc: '结构化起草、改写或提炼核心观点',
    prompt: '请帮我梳理大纲并起草一篇结构清晰、语言精炼的文稿，主题是：',
    iconUrl: heroWriteUrl,
  },
  {
    title: '知识库精准问答',
    desc: '结合本地文档给出带出处的解答',
    prompt: '请检索当前知识库，整理相关核心结论与参考来源：',
    iconUrl: heroKnowledgeUrl,
  },
  {
    title: '方案拆解与图示',
    desc: '生成 Mermaid 流程图与行动清单',
    prompt: '请用 Mermaid 流程图直观梳理以下方案并列出关键步骤：',
    iconUrl: heroPlanUrl,
  },
];

function getEditorialGreeting(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了，想一起梳理点什么？';
  if (h < 12) return '上午好，今天想探索什么？';
  if (h < 18) return '下午好，今天想聊点什么？';
  return '晚上好，今天想聊点什么？';
}

interface CitationSource {
  kind: 'knowledge' | 'web';
  label: string;
  url?: string;
}

/**
 * 从工具调用输出中提取知识库文档来源与联网参考链接，用于回复底部汇总展示。
 */
function extractTurnSources(toolGroups: ToolGroup[]): CitationSource[] {
  const seen = new Set<string>();
  const sources: CitationSource[] = [];

  for (const group of toolGroups) {
    for (const call of group.calls) {
      if (call.phase !== 'done' || !call.detail) continue;

      if (group.name === 'search_knowledge') {
        const kbRegex = /---\s*来源\s*\d+：([^\n（(]+)/g;
        let m: RegExpExecArray | null;
        while ((m = kbRegex.exec(call.detail)) !== null) {
          const docName = m[1].trim();
          const key = `kb:${docName}`;
          if (docName && !seen.has(key)) {
            seen.add(key);
            sources.push({ kind: 'knowledge', label: docName });
          }
        }
        continue;
      }

      if (group.name === 'search' || group.name === 'web_search' || group.name === 'web_fetch') {
        try {
          const parsed = JSON.parse(call.detail) as {
            url?: string;
            title?: string;
            results?: Array<{ title?: string; url?: string }>;
          };
          if (parsed.url && /^https?:\/\//i.test(parsed.url)) {
            const key = `web:${parsed.url}`;
            if (!seen.has(key)) {
              seen.add(key);
              sources.push({
                kind: 'web',
                label: parsed.title?.trim() || new URL(parsed.url).hostname,
                url: parsed.url,
              });
            }
          }
          if (Array.isArray(parsed.results)) {
            for (const item of parsed.results) {
              if (!item?.url || !/^https?:\/\//i.test(item.url)) continue;
              const key = `web:${item.url}`;
              if (!seen.has(key)) {
                seen.add(key);
                sources.push({
                  kind: 'web',
                  label: item.title?.trim() || new URL(item.url).hostname,
                  url: item.url,
                });
              }
            }
          }
        } catch {
          // 非 JSON 输出时回退正则提取
          const urlRegex = /https?:\/\/[^\s"'<>)\]]+/g;
          let m: RegExpExecArray | null;
          while ((m = urlRegex.exec(call.detail)) !== null) {
            const url = m[0];
            const key = `web:${url}`;
            if (!seen.has(key)) {
              seen.add(key);
              let host = url;
              try {
                host = new URL(url).hostname;
              } catch {
                // ignore
              }
              sources.push({ kind: 'web', label: host, url });
            }
          }
        }
      }
    }
  }

  return sources;
}

function ToolCategoryIcon({
  category,
  phase = 'done',
  className = 'h-3.5 w-3.5 shrink-0',
}: {
  category: string;
  phase?: 'start' | 'confirm' | 'error' | 'denied' | 'done';
  className?: string;
}) {
  if (phase === 'start') return <Loader2 className={cn(className, 'animate-spin text-[var(--accent)]')} />;
  if (phase === 'confirm') return <ShieldAlert className={cn(className, 'text-[var(--warning)]')} />;
  if (phase === 'error') return <XCircle className={cn(className, 'text-[var(--danger)]')} />;
  if (phase === 'denied') return <AlertCircle className={cn(className, 'text-[var(--warning)]')} />;

  switch (category) {
    case 'web_search':
      return <IconWebSearch className={cn(className, 'text-[var(--text-muted)]')} />;
    case 'web_fetch':
      return <IconWebFetch className={cn(className, 'text-[var(--text-muted)]')} />;
    case 'rag':
      return <IconKnowledge className={cn(className, 'text-[var(--text-muted)]')} />;
    case 'time':
      return <IconClock className={cn(className, 'text-[var(--text-muted)]')} />;
    case 'plan':
      return <ListTodo className={cn(className, 'text-[var(--text-muted)]')} />;
    case 'hitl':
      return <IconAskUser className={cn(className, 'text-[var(--accent)]')} />;
    default:
      return <Wrench className={cn(className, 'text-[var(--text-secondary)]')} />;
  }
}

function getGroupPhase(group: ToolGroup): 'start' | 'confirm' | 'error' | 'denied' | 'done' {
  const calls = group.calls;
  if (calls.some((c) => c.phase === 'confirm')) return 'confirm';
  if (calls.some((c) => c.phase === 'start')) return 'start';
  if (calls.some((c) => c.phase === 'error')) return 'error';
  if (calls.some((c) => c.phase === 'denied')) return 'denied';
  return 'done';
}

function ProcessStepRow({ group }: { group: ToolGroup }) {
  const [expanded, setExpanded] = useState(false);
  const calls = group.calls;
  const phase = getGroupPhase(group);
  const meta = toolMeta(group.name);
  const totalMs = calls.reduce((acc, c) => acc + (c.durationMs || 0), 0);
  const lastBrief = [...calls].reverse().find((c) => c.brief)?.brief || '';
  const hasInspectableData = calls.some((c) => Boolean(c.arguments || c.detail));
  const canExpand = (meta.expandable || phase === 'error' || phase === 'denied') && hasInspectableData;

  const rowInner = (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <ToolCategoryIcon category={meta.category} phase={phase} />
        <span
          className={cn(
            'shrink-0 text-xs font-medium',
            phase === 'error'
              ? 'text-[var(--danger)]'
              : phase === 'denied'
              ? 'text-[var(--warning)]'
              : 'text-[var(--text-primary)]'
          )}
        >
          {meta.label}
        </span>
        {calls.length > 1 && (
          <span className="shrink-0 rounded-full bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
            ×{calls.length}
          </span>
        )}
        {lastBrief && (
          <span className="truncate text-xs text-[var(--text-muted)]">
            {lastBrief}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
        {totalMs > 0 && <span className="font-mono tabular-nums">{fmtStepDur(totalMs)}</span>}
        {canExpand && (
          <span className="text-[var(--text-muted)]/70 transition-colors group-hover/step:text-[var(--text-secondary)]">
            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </span>
        )}
      </div>
    </>
  );

  return (
    <div>
      {canExpand ? (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className={cn(
            'group/step flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1 text-left transition-colors hover:bg-[var(--bg-hover)]/80 cursor-pointer',
            phase === 'error' && 'bg-red-500/5 hover:bg-red-500/10'
          )}
        >
          {rowInner}
        </button>
      ) : (
        <div className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1">
          {rowInner}
        </div>
      )}

      {canExpand && expanded && (
        <div className="mt-1 ml-6 space-y-2 rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-code)]/80 p-2.5 text-[11px]">
          {calls.map((c, idx) => (
            <div key={c.id || idx} className="space-y-1.5 border-b border-[var(--border-subtle)]/60 pb-2 last:border-b-0 last:pb-0">
              {c.arguments && (
                <div>
                  <div className="mb-0.5 text-[10px] font-medium text-[var(--text-muted)]">参数</div>
                  <pre className="max-h-32 overflow-auto rounded bg-[var(--bg-base)]/80 px-2 py-1.5 font-mono text-[11px] text-[var(--text-secondary)]">
                    {formatMaybeJSON(c.arguments)}
                  </pre>
                </div>
              )}
              {c.detail && (
                <div>
                  <div className="mb-0.5 text-[10px] font-medium text-[var(--text-muted)]">返回摘要</div>
                  <pre className="max-h-44 overflow-auto rounded bg-[var(--bg-base)]/80 px-2 py-1.5 font-mono text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap">
                    {summarizeOutput(c.detail, 2400)}
                  </pre>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function fmtZhElapsed(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}秒`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec > 0 ? `${min}分${sec}秒` : `${min}分`;
}

function ProcessTimeline({ data }: { data: AssistantTurnData }) {
  const hasReasoning = Boolean(data.reasoning?.trim());
  const toolCount = data.toolGroups.length;
  const isStreaming = data.status === 'streaming';
  const isWorking = isStreaming && !data.content;

  const [open, setOpen] = useState(isWorking);
  const [toolsExpanded, setToolsExpanded] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const userToggledRef = useRef(false);

  useEffect(() => {
    if (!isStreaming) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isStreaming]);

  useEffect(() => {
    if (userToggledRef.current) return;
    if (isWorking) {
      setOpen(true);
    } else if (!isStreaming) {
      setOpen(false);
    }
  }, [isWorking, isStreaming]);

  const totalToolMs = useMemo(
    () =>
      data.toolGroups.reduce(
        (acc, g) => acc + g.calls.reduce((s, c) => s + (c.durationMs || 0), 0),
        0
      ),
    [data.toolGroups]
  );

  const elapsedMs = useMemo(() => {
    if (isStreaming && data.startedAt) return Math.max(0, nowTick - data.startedAt);
    if (data.finishedAt && data.startedAt && data.finishedAt > data.startedAt) {
      return data.finishedAt - data.startedAt;
    }
    return totalToolMs;
  }, [isStreaming, nowTick, data.startedAt, data.finishedAt, totalToolMs]);

  const activeGroup = useMemo(
    () => [...data.toolGroups].reverse().find((g) => getGroupPhase(g) === 'start'),
    [data.toolGroups]
  );

  const hasError = useMemo(
    () => data.toolGroups.some((g) => getGroupPhase(g) === 'error'),
    [data.toolGroups]
  );

  // 合并连续工具调用为一行自然中文摘要（对标 DeepSeek 极简时间线）
  const mergedToolSummary = useMemo(() => {
    if (data.toolGroups.length === 0) return '';
    if (activeGroup) {
      const meta = toolMeta(activeGroup.name);
      const brief = [...activeGroup.calls].reverse().find((c) => c.brief)?.brief;
      return brief ? `正在${meta.label} · ${brief}` : `正在${meta.label}…`;
    }
    const uniqueLabels: string[] = [];
    for (const g of data.toolGroups) {
      const label = toolMeta(g.name).label;
      if (!uniqueLabels.includes(label)) uniqueLabels.push(label);
    }
    const shown = uniqueLabels.slice(0, 3).map((l) => (l.startsWith('已') ? l : `已${l}`));
    const suffix = uniqueLabels.length > 3 || data.toolGroups.length > 3 ? '等' : '';
    return `${shown.join('，')}${suffix}`;
  }, [data.toolGroups, activeGroup]);

  const headerText = useMemo(() => {
    if (isWorking) {
      if (activeGroup) {
        const meta = toolMeta(activeGroup.name);
        return elapsedMs >= 1000
          ? `正在${meta.label}，已用时 ${fmtZhElapsed(elapsedMs)}`
          : `正在${meta.label}…`;
      }
      return elapsedMs >= 1000
        ? `深度思考中，已用时 ${fmtZhElapsed(elapsedMs)}`
        : '深度思考中…';
    }
    if (data.interrupted) {
      return elapsedMs >= 1000 ? `已被打断，用时 ${fmtZhElapsed(elapsedMs)}` : '已被打断';
    }
    if (data.status === 'aborted') {
      return elapsedMs >= 1000 ? `已停止生成，用时 ${fmtZhElapsed(elapsedMs)}` : '已停止生成';
    }
    if (data.status === 'error') {
      return elapsedMs >= 1000 ? `执行出错，用时 ${fmtZhElapsed(elapsedMs)}` : '执行出错';
    }
    if (elapsedMs >= 1000) {
      return `已完成，用时 ${fmtZhElapsed(elapsedMs)}`;
    }
    return '已完成分析';
  }, [isWorking, activeGroup, elapsedMs, data.interrupted, data.status]);

  return (
    <div className="mb-3">
      {/* 顶部极简状态行（无外框，仿 DeepSeek 扁平排版） */}
      <button
        type="button"
        onClick={() => {
          userToggledRef.current = true;
          setOpen((v) => !v);
        }}
        className={cn(
          'group/hdr inline-flex items-center gap-1.5 py-0.5 text-[13px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] cursor-pointer',
          hasError && !isWorking && 'text-[var(--danger)]'
        )}
      >
        <span className={cn('tabular-nums', isWorking && 'fw-thinking-shimmer text-[var(--text-secondary)]')}>
          {headerText}
        </span>
        <span className="text-[var(--text-muted)]/80 transition-transform duration-200 group-hover/hdr:text-[var(--text-primary)]">
          {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </span>
      </button>

      {open && (
        <div className="fw-msg-in mt-2 border-y border-[var(--border-subtle)]/75 py-3 space-y-2.5 text-[13px]">
          {/* 思考/分析内容 */}
          {hasReasoning && (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-[var(--text-muted)]">
                <Atom className={cn('h-3.5 w-3.5 shrink-0', isWorking && 'animate-spin [animation-duration:6s] text-[var(--accent)]')} />
                <span>
                  {isWorking ? '正在分析…' : data.interrupted ? '分析已被打断' : '已完成分析'}
                </span>
              </div>
              <div className="max-h-72 overflow-y-auto border-l-2 border-[var(--border-subtle)]/90 pl-3 whitespace-pre-wrap text-[12.5px] leading-[1.68] text-[var(--text-muted)]/85">
                {data.reasoning}
              </div>
            </div>
          )}

          {/* 合并后的工具调用摘要行（点击展开各步详情） */}
          {toolCount > 0 && (
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => setToolsExpanded((v) => !v)}
                className="group/tools flex w-full items-center gap-2 rounded-md py-0.5 text-left text-[13px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] cursor-pointer"
              >
                {activeGroup ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                ) : (
                  <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                )}
                <span className="min-w-0 truncate">{mergedToolSummary}</span>
                {totalToolMs > 0 && !activeGroup && (
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--text-muted)]/80">
                    · {fmtStepDur(totalToolMs)}
                  </span>
                )}
                <span className="ml-auto shrink-0 text-[var(--text-muted)]/70 transition-colors group-hover/tools:text-[var(--text-primary)]">
                  {toolsExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </span>
              </button>

              {toolsExpanded && (
                <div className="fw-msg-in pl-4 pt-0.5 space-y-0.5">
                  {data.toolGroups.map((grp) => (
                    <ProcessStepRow key={grp.key} group={grp} />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 重试记录（极简灰字 + 信号图标） */}
          {data.retries.length > 0 && (
            <div className="space-y-1">
              {data.retries.map((r) => (
                <div
                  key={r.id}
                  className="flex items-center gap-2 text-[13px] text-[var(--text-muted)]"
                >
                  <Wifi className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  <span className="leading-snug">{r.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function UserBubble({
  data,
  onOpenImage,
}: {
  data: UserMessageData;
  onOpenImage: (img: { url: string; name: string }) => void;
}) {
  const { rollbackToTurn, sendMessage, busy } = useFlintway();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.content);
  const [submitting, setSubmitting] = useState(false);
  const [confirmRollback, setConfirmRollback] = useState(false);

  const canSaveEdit = Boolean(draft.trim() || (data.attachments && data.attachments.length > 0));

  const handleSaveAndResend = async () => {
    const next = draft.trim();
    if (!canSaveEdit || submitting) return;
    setSubmitting(true);
    try {
      const ok = await rollbackToTurn(data.turnIndex, true);
      if (!ok) return;
      setEditing(false);
      await sendMessage(next, data.attachments);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fw-msg-in group w-full">
      <div className="flex w-full flex-col items-end space-y-1.5">
        {editing ? (
          <div className="w-full space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 shadow-[var(--shadow-card)]">
            <textarea
              autoFocus
              rows={3}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setEditing(false);
                  setDraft(data.content);
                } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void handleSaveAndResend();
                }
              }}
              className="w-full resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-[14px] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditing(false);
                  setDraft(data.content);
                }}
                className="rounded-lg px-3 py-1.5 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={submitting || !canSaveEdit}
                onClick={() => void handleSaveAndResend()}
                className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:opacity-40 cursor-pointer"
              >
                {submitting ? '重发中…' : '保存并重发'}
              </button>
            </div>
          </div>
        ) : (
          <div className="w-fit max-w-[88%] rounded-3xl rounded-br-lg border border-[var(--bubble-user-border)] bg-[var(--bubble-user-bg)] px-4 py-3 text-[14.5px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words">
            {data.content && <div>{data.content}</div>}
            {data.attachments?.length > 0 && (
              <div className={cn('flex flex-wrap gap-2', data.content && 'mt-2.5')}>
                {data.attachments.map((att, i) =>
                  isImageAttachment(att) && att.url ? (
                    <button
                      key={i}
                      type="button"
                      onClick={() => onOpenImage({ url: att.url!, name: att.name || 'image' })}
                      title="点击查看大图"
                      className="group/img relative overflow-hidden rounded-xl border border-[var(--border-subtle)] cursor-zoom-in"
                    >
                      <img
                        src={att.url}
                        alt={att.name || 'attachment'}
                        className="h-16 w-16 object-cover transition-transform group-hover/img:scale-105"
                      />
                    </button>
                  ) : (
                    <span
                      key={i}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]"
                    >
                      <FileText className="h-3.5 w-3.5 text-[var(--accent)]" />
                      {att.name || '附件'}
                    </span>
                  )
                )}
              </div>
            )}
          </div>
        )}

        {!busy && !editing && (
          <div className="flex h-5 items-center gap-1.5 pr-1 text-[11px] text-[var(--text-muted)]">
            {confirmRollback ? (
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent)]/30 bg-[var(--accent-soft)] px-2 py-0.5 text-[11px]">
                <span className="text-[var(--accent-hover)]">撤回此轮并放回输入框？</span>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmRollback(false);
                    void rollbackToTurn(data.turnIndex);
                  }}
                  className="rounded bg-[var(--accent)] px-1.5 py-0.5 font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] cursor-pointer"
                >
                  确认
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmRollback(false)}
                  className="rounded px-1.5 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  取消
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setDraft(data.content);
                    setEditing(true);
                  }}
                  title="原地编辑此消息并重新生成"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 opacity-100 transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] md:opacity-0 md:group-hover:opacity-100 cursor-pointer"
                >
                  <Pencil className="h-3 w-3" /> 编辑
                </button>
                <button
                  type="button"
                  onClick={() => void rollbackToTurn(data.turnIndex)}
                  title="回退此轮次并把原消息与附件放回输入框"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 opacity-100 transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] md:opacity-0 md:group-hover:opacity-100 cursor-pointer"
                >
                  <IconRollback className="h-3 w-3" /> 回退
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function InlineAskUserCard() {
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
    <div className="fw-msg-in my-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)]">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="fw-breathe-dot inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" />
          <span className="text-xs font-semibold text-[var(--text-primary)]">需要你的确认</span>
        </div>
        <span className="text-[11px] text-[var(--text-muted)]">回答后将在当前回复中继续生成</span>
      </div>

      <div className="space-y-3.5">
        {pendingAsk.questions.map((q, qIdx) => (
          <div key={qIdx} className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-[13px] font-medium text-[var(--text-primary)]">
              <span>{q.question || `问题 ${qIdx + 1}`}</span>
              {q.options && q.options.length > 0 && (
                <span className="shrink-0 rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] font-normal text-[var(--text-muted)]">
                  {q.multi_select ? '可多选' : '单选'}
                </span>
              )}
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
                        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors cursor-pointer',
                        isSel
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-hover)] font-medium'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                      )}
                    >
                      {isSel && <Check className="h-3 w-3 shrink-0" />}
                      <span>{opt}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <input
              type="text"
              value={custom[qIdx] || ''}
              onChange={(e) => setCustom((p) => ({ ...p, [qIdx]: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleSubmit(false);
                }
              }}
              placeholder={q.options?.length ? '或其他补充说明（可选，回车提交）' : '请输入你的回答（回车提交）'}
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        ))}
      </div>

      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => handleSubmit(true)}
          className="rounded-lg px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          跳过，由你决定
        </button>
        <button
          type="button"
          onClick={() => handleSubmit(false)}
          className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-fg)] shadow-xs transition-colors hover:bg-[var(--accent-hover)] cursor-pointer"
        >
          提交并继续
        </button>
      </div>
    </div>
  );
}

function AssistantBubble({ data }: { data: AssistantTurnData }) {
  const { rollbackToTurn, sendMessage, busy, openWorkbenchTab, pendingAsk } = useFlintway();
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const hasProcess = Boolean(data.reasoning?.trim() || data.toolGroups.length > 0 || data.retries.length > 0);
  const isWaitingForUser = data.status === 'streaming' && Boolean(pendingAsk);
  const sources = useMemo(() => extractTurnSources(data.toolGroups), [data.toolGroups]);

  const canRetry = Boolean(
    data.promptForRetry || (data.attachmentsForRetry && data.attachmentsForRetry.length > 0)
  );

  const handleRetry = async () => {
    if (busy || !canRetry) return;
    if (typeof data.turnIndex === 'number' && data.turnIndex >= 0) {
      const ok = await rollbackToTurn(data.turnIndex, true);
      if (!ok) return;
    }
    await sendMessage(data.promptForRetry || '', data.attachmentsForRetry);
  };

  const handleCopy = () => {
    void navigator.clipboard.writeText(data.content || '');
    setCopied(true);
    toast.success('已复制回复内容');
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="fw-msg-in group flex items-start gap-3">
      <div className="fw-logo-trigger mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]">
        <FlintLogo className="h-[18px] w-[18px]" active={data.status === 'streaming'} interactive />
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        {/* Unified Collapsible Thinking & Process Timeline */}
        {hasProcess && <ProcessTimeline data={data} />}

        {/* Main Content */}
        {data.content ? (
          <MarkdownRenderer content={data.content} streaming={data.status === 'streaming' && !isWaitingForUser} />
        ) : data.status === 'streaming' && !hasProcess && !isWaitingForUser ? (
          <div className="flex items-center gap-2.5 py-1.5 text-xs">
            <span className="fw-breathe-dot inline-block h-2 w-2 rounded-full bg-[var(--accent)]" />
            <span className="fw-thinking-shimmer font-medium">思考与检索中…</span>
          </div>
        ) : null}

        {/* Inline Mid-Turn Question Card (ask_user_question) */}
        {isWaitingForUser && <InlineAskUserCard />}

        {/* Collapsible Reference Sources Strip */}
        {sources.length > 0 && (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-2.5 py-1.5">
            <button
              type="button"
              onClick={() => setSourcesOpen((v) => !v)}
              className="flex w-full items-center justify-between text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <span className="flex items-center gap-1.5 font-medium">
                <BookOpen className="h-3 w-3 text-[var(--accent)]" />
                <span>参考来源 ({sources.length})</span>
              </span>
              {sourcesOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            </button>
            {sourcesOpen && (
              <div className="mt-1.5 flex flex-wrap gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
                {sources.map((src, i) =>
                  src.kind === 'knowledge' ? (
                    <button
                      key={i}
                      type="button"
                      onClick={() => openWorkbenchTab('knowledge')}
                      title="在右侧知识库面板查看文档"
                      className="inline-flex max-w-[220px] items-center gap-1 rounded-md border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 px-2 py-0.5 text-[11px] text-[var(--accent-hover)] hover:bg-[var(--accent-soft)] cursor-pointer"
                    >
                      <BookOpen className="h-3 w-3 shrink-0" />
                      <span className="truncate">{src.label}</span>
                    </button>
                  ) : (
                    <a
                      key={i}
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex max-w-[240px] items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--accent)]/40 hover:text-[var(--text-primary)]"
                    >
                      <Globe className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                      <span className="truncate">{src.label}</span>
                      <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-60" />
                    </a>
                  )
                )}
              </div>
            )}
          </div>
        )}

        {data.status === 'error' && data.error && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--danger)]/30 bg-[var(--danger)]/10 px-3.5 py-2.5 text-xs text-[var(--danger)]">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="break-words leading-relaxed">{data.error}</span>
            </div>
            {canRetry && !busy && (
              <button
                type="button"
                onClick={() => void handleRetry()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--danger)]/35 bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--danger)] transition-colors hover:bg-[var(--danger)] hover:text-white active:scale-[0.98] cursor-pointer"
              >
                <IconRetry className="h-3 w-3" />
                <span>重试</span>
              </button>
            )}
          </div>
        )}

        {data.status === 'aborted' && (
          <div className="text-[11px] text-[var(--text-muted)]">
            {data.interrupted ? '已被打断，已切换至新回答' : '已停止生成'}
          </div>
        )}

        {/* Actions */}
        {data.status !== 'streaming' && (
          <div className="flex items-center gap-1.5 pt-1 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100">
            {data.content && (
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[var(--success)]" /> : <IconCopy className="h-3.5 w-3.5" />}
                <span>复制</span>
              </button>
            )}
            {canRetry && !busy && (
              <button
                type="button"
                onClick={() => void handleRetry()}
                title="回退此轮并原地重新生成"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <IconRetry className="h-3.5 w-3.5" />
                <span>重试</span>
              </button>
            )}
            {data.finishedAt && (
              <span className="ml-auto font-mono text-[10px] text-[var(--text-muted)]">
                {fmtStepDur(data.finishedAt - data.startedAt)}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function ChatPane() {
  const {
    liveSteps,
    presenterView,
    presenterDegraded,
    entries,
    currentSessionId,
    currentModel,
    setActiveView,
    insertIntoComposer,
    interview,
    pendingConfirm,
    pendingPlan,
  } = useFlintway();

  const [stepsOpen, setStepsOpen] = useState(true);
  const [autoScroll, setAutoScroll] = useState(true);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; name: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const scrollToBottom = (smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  };

  useEffect(() => {
    setAutoScroll(true);
    requestAnimationFrame(() => scrollToBottom());
  }, [currentSessionId]);

  useEffect(() => {
    if (autoScroll) scrollToBottom();
  }, [entries, autoScroll, interview, pendingConfirm, pendingPlan]);

  useEffect(() => {
    if (!lightboxImage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxImage(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxImage]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    setAutoScroll(near);
  };

  const visibleEntries = entries.filter(
    (e) => e.kind === 'user' || e.kind === 'assistant' || e.kind === 'proactive'
  );
  const hasInteractionCard = Boolean(interview || pendingConfirm || pendingPlan);

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden bg-[var(--bg-base)]">
      {/* Unconfigured Model Banner (non-empty conversation fallback) */}
      {!currentModel && visibleEntries.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs text-[var(--text-secondary)]">
          <div className="flex items-center gap-2">
            <Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <span>尚未配置默认模型或 API Key，配置后即可继续对话。</span>
          </div>
          <button
            type="button"
            onClick={() => setActiveView('models')}
            className="rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)] cursor-pointer"
          >
            去配置模型
          </button>
        </div>
      )}

      {/* Live Steps Bar：presenter 步骤树投影（父子缩进、悬空降级为根、
          skipped 不计进度总数）；无投影时 liveSteps 为旧事件兼容形状 */}
      {liveSteps.length > 0 && (
        <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-1.5">
          <button
            type="button"
            onClick={() => setStepsOpen((v) => !v)}
            className="flex w-full items-center justify-between text-xs font-medium text-[var(--text-secondary)] cursor-pointer"
          >
            <span className="flex items-center gap-1.5">
              <ListTodo className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>
                任务进度 ({stepProgress(presenterView ?? { steps: liveSteps }).done}/
                {stepProgress(presenterView ?? { steps: liveSteps }).total})
              </span>
              {presenterView?.outcome && presenterView.outcome !== 'running' && (
                <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]">
                  {presenterView.interrupted
                    ? '已被打断'
                    : presenterView.outcome === 'completed'
                    ? '已完成'
                    : presenterView.outcome}
                </span>
              )}
            </span>
            {stepsOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </button>
          {stepsOpen && (
            <div className="mt-1.5 grid gap-1 pb-1">
              {flattenSteps(presenterView ?? { steps: liveSteps }).map(({ step: st, depth }) => (
                <div
                  key={st.id}
                  className="flex items-center gap-2 text-xs"
                  style={{ paddingLeft: depth * 18 }}
                >
                  {st.status === 'done' ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
                  ) : st.status === 'in_progress' ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                  ) : st.status === 'failed' ? (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" />
                  ) : st.status === 'skipped' ? (
                    <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-[10px] text-[var(--text-muted)]">—</span>
                  ) : (
                    <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-[var(--border-strong)]" />
                  )}
                  <span
                    className={cn(
                      st.status === 'done' || st.status === 'skipped'
                        ? 'text-[var(--text-muted)] line-through'
                        : st.status === 'in_progress'
                        ? 'font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)]'
                    )}
                  >
                    {st.title || '未命名步骤'}
                    {st.parent_missing && (
                      <span className="ml-1.5 text-[10px] text-[var(--text-muted)]">（父步骤缺失，已按根步骤显示）</span>
                    )}
                  </span>
                </div>
              ))}
              {deferredQueue(presenterView).length > 0 && (
                <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                  {deferredQueue(presenterView).length} 条排队消息本轮未消费
                  {presenterView?.deferred_reason ? `（${presenterView.deferred_reason}）` : ''}
                  ：「{refPreview(deferredQueue(presenterView)[0].ref)}」等，将在下一轮处理，不会静默丢失。
                </div>
              )}
              {presenterDegraded && (
                <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                  投影降级：{presenterDegraded}（步骤/队列已回退旧事件渲染）
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* presenter 错误卡：失败必须出声，人话标题 + 建议 + 原始错误折叠 */}
      {(presenterView?.errors || [])
        .filter((e) => e.status === 'active')
        .map((e) => (
          <div
            key={e.id}
            className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2"
          >
            <div className="flex items-center gap-2 text-xs font-medium text-[var(--danger)]">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              {e.title}
              {e.retryable && (
                <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]">
                  可重试
                </span>
              )}
            </div>
            {e.suggestion && (
              <div className="mt-0.5 pl-5 text-[11px] text-[var(--text-secondary)]">{e.suggestion}</div>
            )}
            {refPreview(e.detail_ref) && (
              <details className="mt-1 pl-5 text-[11px] text-[var(--text-muted)]">
                <summary className="cursor-pointer">原始错误</summary>
                <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono">
                  {refPreview(e.detail_ref)}
                </pre>
              </details>
            )}
          </div>
        ))}

      {/* Chat Scroll Area or Centered Editorial Empty State */}
      {visibleEntries.length === 0 && !hasInteractionCard ? (
        <div className="fw-hero-glow flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 pb-12 pt-6">
          <div className="fw-msg-in flex w-full max-w-[740px] flex-col items-center text-center">
            <div
              title="悬停触发线性重绘 · 点击擦出火石火花"
              className="fw-logo-trigger group fw-hero-float mb-5 flex h-14 w-14 items-center justify-center text-[var(--text-primary)]"
            >
              <FlintLogo className="h-12 w-12" animated interactive />
            </div>
            <h1 className="font-editorial text-[30px] sm:text-[34px] font-medium leading-tight tracking-tight text-[var(--text-primary)]">
              {getEditorialGreeting()}
            </h1>
            <div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-xs text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <Globe className="h-3.5 w-3.5 text-[var(--accent)]" />
                联网深研
              </span>
              <span className="inline-flex items-center gap-1.5">
                <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
                持久知识库
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Paperclip className="h-3.5 w-3.5 text-[var(--accent)]" />
                文档与图片
              </span>
            </div>

            {!currentModel && (
              <div className="mt-5 flex w-full items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-left text-xs text-[var(--text-secondary)]">
                <div className="flex min-w-0 items-center gap-2">
                  <Cpu className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                  <span className="truncate">尚未配置默认模型或 API Key，配置后即可开始对话</span>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveView('models')}
                  className="shrink-0 rounded-xl bg-[var(--accent)] px-3 py-1.5 text-[11px] font-medium text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)] cursor-pointer"
                >
                  去配置模型
                </button>
              </div>
            )}

            <div className="mt-6 w-full text-left">
              <ComposerDock centered />
            </div>

            <div className="mt-5 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
              {HERO_CARDS.map((card) => (
                <button
                  key={card.title}
                  type="button"
                  onClick={() => insertIntoComposer(card.prompt)}
                  className="group fw-card-lift flex items-center gap-3.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 p-4 text-left hover:border-[var(--accent)]/40 hover:bg-[var(--bg-surface)] cursor-pointer"
                >
                  <img
                    src={card.iconUrl}
                    alt={card.title}
                    className="fw-icon-pop h-10 w-10 shrink-0 rounded-xl"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                      {card.title}
                    </div>
                    <div className="mt-1 truncate text-xs text-[var(--text-muted)]">
                      {card.desc}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="flex-1 overflow-y-auto px-4 py-7"
        >
          <div className="mx-auto max-w-[760px] space-y-8">
            {visibleEntries.map((entry) =>
              entry.kind === 'user' ? (
                <UserBubble key={entry.data.id} data={entry.data} onOpenImage={setLightboxImage} />
              ) : entry.kind === 'assistant' ? (
                <AssistantBubble key={entry.data.id} data={entry.data} />
              ) : entry.kind === 'proactive' ? (
                <ProactiveCard key={entry.data.id} data={entry.data} />
              ) : null
            )}
            {/* 交互卡片内嵌对话流末尾：反问访谈 / 工具审批 / 计划审批 */}
            <InterviewCard />
            <ConfirmCard />
            <PlanApprovalCard />
          </div>
        </div>
      )}

      {!autoScroll && (visibleEntries.length > 0 || hasInteractionCard) && (
        <button
          type="button"
          onClick={() => {
            setAutoScroll(true);
            scrollToBottom(true);
          }}
          title="回到底部"
          className="fw-popover-anim absolute bottom-4 left-1/2 -translate-x-1/2 flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 text-[var(--text-secondary)] shadow-[var(--shadow-card)] backdrop-blur-xs transition-all hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] active:scale-95 cursor-pointer"
        >
          <ArrowDown className="h-4 w-4" />
        </button>
      )}

      {/* Image Lightbox Modal */}
      {lightboxImage && (
        <div
          onClick={() => setLightboxImage(null)}
          className="fw-overlay-anim fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="fw-popover-anim relative flex max-h-[90vh] max-w-[90vw] flex-col items-center gap-3"
          >
            <img
              src={lightboxImage.url}
              alt={lightboxImage.name}
              className="max-h-[80vh] max-w-[88vw] rounded-xl border border-white/15 object-contain shadow-2xl"
            />
            <div className="flex items-center gap-3 rounded-full border border-white/15 bg-black/70 px-3.5 py-1.5 text-xs text-white/90">
              <span className="max-w-[260px] truncate">{lightboxImage.name}</span>
              <a
                href={lightboxImage.url}
                download={lightboxImage.name}
                className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2 py-0.5 text-[11px] hover:bg-white/25"
              >
                <Download className="h-3 w-3" /> 下载
              </a>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                title="关闭 (Esc)"
                className="rounded-full p-1 hover:bg-white/20 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
