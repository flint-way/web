import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  BookOpen,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Globe,
  Cpu,
  History,
  ListTodo,
  Loader2,
  Pencil,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  User,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { isImageAttachment } from '@flint-way/utils';
import { useFlintway } from '@/store/useFlintwayStore';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import { cn, fmtStepDur, formatMaybeJSON, summarizeOutput, toolMeta } from '@/lib/utils';
import type { AssistantTurnData, ToolGroup, UserMessageData } from '@/lib/types';

const QUICK_PROMPTS = [
  {
    title: '联网检索与汇总',
    desc: '调用只读搜索获取最新资料并结构化整理',
    prompt: '帮我联网搜索近期大模型 Agent 架构的最新进展，并用 Markdown 表格对比核心差异。',
  },
  {
    title: '网页正文深度解读',
    desc: '输入公开链接提取正文、提炼要点与结论',
    prompt: '请帮我阅读并总结指定网页的核心观点，列出关键结论与适用场景。',
  },
  {
    title: '文档与图片多模态问答',
    desc: '支持 Ctrl+V 粘贴截图或拖拽 PDF / Markdown / TXT',
    prompt: '我将上传一份文档或截图，请帮我提炼关键信息、绘制 Mermaid 流程图并整理成待办清单。',
  },
  {
    title: '知识库检索问答',
    desc: '结合全局持久 RAG 知识库提供可追溯的准确回答',
    prompt: '检索当前知识库，整理核心设计原则与常见问题解答。',
  },
];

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

      if (group.name === 'web_search' || group.name === 'web_fetch') {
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

function ToolGroupRow({ group }: { group: ToolGroup }) {
  const [expanded, setExpanded] = useState(false);

  const calls = group.calls;
  let phase: 'start' | 'confirm' | 'error' | 'denied' | 'done' = 'done';
  if (calls.some((c) => c.phase === 'confirm')) phase = 'confirm';
  else if (calls.some((c) => c.phase === 'start')) phase = 'start';
  else if (calls.some((c) => c.phase === 'error')) phase = 'error';
  else if (calls.some((c) => c.phase === 'denied')) phase = 'denied';

  const totalMs = calls.reduce((acc, c) => acc + (c.durationMs || 0), 0);
  const lastBrief = [...calls].reverse().find((c) => c.brief)?.brief || '';

  return (
    <div
      className={cn(
        'rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] transition-colors',
        phase === 'error' && 'border-red-500/30 bg-red-500/5',
        phase === 'denied' && 'border-amber-500/30 bg-amber-500/5'
      )}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] cursor-pointer"
      >
        <div className="flex min-w-0 items-center gap-2">
          {phase === 'start' && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />}
          {phase === 'confirm' && <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />}
          {phase === 'done' && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
          {phase === 'error' && <XCircle className="h-3.5 w-3.5 shrink-0 text-red-400" />}
          {phase === 'denied' && <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-400" />}

          <span className="font-medium text-[var(--text-primary)]">{toolMeta(group.name).label}</span>
          {calls.length > 1 && (
            <span className="rounded bg-[var(--bg-elevated)] px-1 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
              ×{calls.length}
            </span>
          )}
          {lastBrief && (
            <span className="truncate font-mono text-[11px] text-[var(--text-muted)]">
              {lastBrief}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--text-muted)]">
          <span className="font-mono">{totalMs > 0 ? fmtStepDur(totalMs) : ''}</span>
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </div>
      </button>

      {expanded && (
        <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] px-3 py-2 text-[11px]">
          {calls.map((c, idx) => (
            <div key={c.id || idx} className="space-y-1.5 py-1.5 first:pt-0 last:pb-0">
              {c.arguments && (
                <div>
                  <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    参数
                  </div>
                  <pre className="max-h-36 overflow-auto rounded bg-[var(--bg-base)] p-2 font-mono text-[11px] text-[var(--text-secondary)]">
                    {formatMaybeJSON(c.arguments)}
                  </pre>
                </div>
              )}
              {c.detail && (
                <div>
                  <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    输出
                  </div>
                  <pre className="max-h-48 overflow-auto rounded bg-[var(--bg-base)] p-2 font-mono text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap">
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

  const handleSaveAndResend = async () => {
    const next = draft.trim();
    if (!next || submitting) return;
    setSubmitting(true);
    try {
      await rollbackToTurn(data.turnIndex);
      setEditing(false);
      await sendMessage(next);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="group flex justify-end">
      <div className="max-w-[82%] space-y-1.5">
        <div className="flex items-center justify-end gap-2 text-[11px] text-[var(--text-muted)]">
          {!busy && !editing && (
            <>
              <button
                type="button"
                onClick={() => {
                  setDraft(data.content);
                  setEditing(true);
                }}
                title="编辑此消息并重新生成回答"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 opacity-0 transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100 cursor-pointer"
              >
                <Pencil className="h-3 w-3" /> 编辑
              </button>
              <button
                type="button"
                onClick={() => void rollbackToTurn(data.turnIndex)}
                title="回退到此轮次之前"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 opacity-0 transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100 cursor-pointer"
              >
                <History className="h-3 w-3" /> 回退
              </button>
            </>
          )}
          <span className="flex items-center gap-1">
            你 <User className="h-3 w-3" />
          </span>
        </div>
        {editing ? (
          <div className="w-full min-w-[260px] sm:min-w-[420px] space-y-2 rounded-2xl rounded-tr-sm border border-[var(--accent)]/50 bg-[var(--bg-surface)] p-2.5 shadow-sm">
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
              className="w-full resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2.5 py-2 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setEditing(false);
                  setDraft(data.content);
                }}
                className="rounded-md px-2.5 py-1 text-xs text-[var(--text-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={submitting || !draft.trim()}
                onClick={() => void handleSaveAndResend()}
                className="rounded-md bg-[var(--accent)] px-3 py-1 text-xs font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:opacity-40 cursor-pointer"
              >
                {submitting ? '重发中…' : '保存并重发'}
              </button>
            </div>
          </div>
        ) : (
          <div className="rounded-2xl rounded-tr-sm border border-[var(--accent)]/25 bg-[var(--accent-soft)] px-3.5 py-2.5 text-[13px] text-[var(--text-primary)] whitespace-pre-wrap break-words">
            {data.content}
          </div>
        )}
        {data.attachments?.length > 0 && (
          <div className="flex flex-wrap justify-end gap-1.5">
            {data.attachments.map((att, i) =>
              isImageAttachment(att) && att.url ? (
                <button
                  key={i}
                  type="button"
                  onClick={() => onOpenImage({ url: att.url!, name: att.name || 'image' })}
                  title="点击查看大图"
                  className="group/img relative overflow-hidden rounded-lg border border-[var(--border-subtle)] cursor-zoom-in"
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
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                >
                  <FileText className="h-3 w-3" />
                  {att.name || '附件'}
                </span>
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function AssistantBubble({ data }: { data: AssistantTurnData }) {
  const { sendMessage, busy, openWorkbenchTab } = useFlintway();
  const [reasonOpen, setReasonOpen] = useState(data.status === 'streaming');
  const userToggledReasonRef = useRef(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  // 流式思考阶段默认展开，生成结束后自动折叠（若用户手动点击过则尊重用户操作）
  useEffect(() => {
    if (userToggledReasonRef.current) return;
    if (data.status === 'streaming' && data.reasoning) {
      setReasonOpen(true);
    } else if (data.status !== 'streaming') {
      setReasonOpen(false);
    }
  }, [data.status, Boolean(data.reasoning)]);

  const sources = useMemo(() => extractTurnSources(data.toolGroups), [data.toolGroups]);

  const handleCopy = () => {
    void navigator.clipboard.writeText(data.content || '');
    setCopied(true);
    toast.success('已复制回复内容');
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="group flex items-start gap-2.5">
      <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--accent-hover)]">
        <Bot className="h-3.5 w-3.5" />
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        {/* Reasoning Block */}
        {data.reasoning && (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <button
              type="button"
              onClick={() => {
                userToggledReasonRef.current = true;
                setReasonOpen((v) => !v);
              }}
              className="flex w-full items-center justify-between px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <span className="flex items-center gap-1.5 font-medium">
                <Brain className="h-3.5 w-3.5 text-[var(--accent)]" />
                深度思考过程
              </span>
              {reasonOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
            {reasonOpen && (
              <div className="border-t border-[var(--border-subtle)] px-3 py-2 text-xs leading-relaxed text-[var(--text-muted)] whitespace-pre-wrap">
                {data.reasoning}
              </div>
            )}
          </div>
        )}

        {/* Retry / Failover notices */}
        {data.retries.map((r) => (
          <div
            key={r.id}
            className="flex items-center gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-300"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span>{r.message}</span>
          </div>
        ))}

        {/* Tool Groups */}
        {data.toolGroups.length > 0 && (
          <div className="space-y-1.5">
            {data.toolGroups.map((grp) => (
              <ToolGroupRow key={grp.key} group={grp} />
            ))}
          </div>
        )}

        {/* Main Content */}
        {data.content ? (
          <MarkdownRenderer content={data.content} streaming={data.status === 'streaming'} />
        ) : data.status === 'streaming' ? (
          <div className="flex items-center gap-2 py-1 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
            <span>思考与检索中…</span>
          </div>
        ) : null}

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
          <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {data.error}
          </div>
        )}

        {data.status === 'aborted' && (
          <div className="text-[11px] text-[var(--text-muted)]">已停止生成</div>
        )}

        {/* Actions */}
        {data.status !== 'streaming' && (
          <div className="flex items-center gap-1.5 pt-0.5 opacity-0 transition-opacity group-hover:opacity-100">
            {data.content && (
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                <span>复制</span>
              </button>
            )}
            {data.promptForRetry && !busy && (
              <button
                type="button"
                onClick={() => void sendMessage(data.promptForRetry)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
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
    entries,
    sendMessage,
    currentModel,
    setActiveView,
  } = useFlintway();

  const [stepsOpen, setStepsOpen] = useState(true);
  const [autoScroll, setAutoScroll] = useState(true);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; name: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  useEffect(() => {
    if (autoScroll) scrollToBottom();
  }, [entries, autoScroll]);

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

  const visibleEntries = entries.filter((e) => e.kind === 'user' || e.kind === 'assistant');

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden bg-[var(--bg-base)]">
      {/* Unconfigured Model Setup Banner */}
      {!currentModel && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <Cpu className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>尚未配置默认模型或 API Key，配置后即可开始对话。</span>
          </div>
          <button
            type="button"
            onClick={() => setActiveView('models')}
            className="rounded-md bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/30 cursor-pointer"
          >
            去配置模型
          </button>
        </div>
      )}

      {/* Live Steps Bar */}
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
                任务进度 ({liveSteps.filter((s) => s.status === 'done').length}/{liveSteps.length})
              </span>
            </span>
            {stepsOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </button>
          {stepsOpen && (
            <div className="mt-1.5 grid gap-1 pb-1">
              {liveSteps.map((st, idx) => (
                <div key={idx} className="flex items-center gap-2 text-xs">
                  {st.status === 'done' ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  ) : st.status === 'in_progress' ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                  ) : st.status === 'failed' ? (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-red-400" />
                  ) : (
                    <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-[var(--border-strong)]" />
                  )}
                  <span
                    className={cn(
                      st.status === 'done'
                        ? 'text-[var(--text-muted)] line-through'
                        : st.status === 'in_progress'
                        ? 'font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)]'
                    )}
                  >
                    {st.title || st.text || `步骤 ${idx + 1}`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Chat Scroll Area */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-4 py-6"
      >
        <div className="mx-auto max-w-3xl space-y-6">
          {visibleEntries.length === 0 ? (
            <section className="flex flex-col items-center justify-center py-12 text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-sm">
                <img src="/brand.svg" alt="Flintway" className="h-7 w-7 object-contain" />
              </div>
              <div className="mb-1.5 flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                <span>Flintway Web · 零破坏面问答与知识空间</span>
              </div>
              <h1 className="mt-2 text-xl font-semibold tracking-tight text-[var(--text-primary)]">
                今天想查资料、读文档还是聊点什么？
              </h1>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--text-muted)]">
                支持 <code className="rounded bg-[var(--bg-elevated)] px-1 py-0.5 font-mono">Ctrl+V</code> 粘贴截图、
                拖拽上传 PDF/Markdown/TXT，右侧工作台可随时管理全局知识库与预览 Artifact。
              </p>

              <div className="mt-7 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
                {QUICK_PROMPTS.map((card) => (
                  <button
                    key={card.title}
                    type="button"
                    onClick={() => void sendMessage(card.prompt)}
                    className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 text-left transition-all hover:border-[var(--accent)]/50 hover:bg-[var(--bg-elevated)] cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-xs font-medium text-[var(--text-primary)]">
                      <span>{card.title}</span>
                      <Wrench className="h-3.5 w-3.5 text-[var(--text-muted)] transition-colors group-hover:text-[var(--accent)]" />
                    </div>
                    <div className="mt-1 text-[11px] text-[var(--text-muted)]">{card.desc}</div>
                  </button>
                ))}
              </div>
            </section>
          ) : (
            visibleEntries.map((entry) =>
              entry.kind === 'user' ? (
                <UserBubble key={entry.data.id} data={entry.data} onOpenImage={setLightboxImage} />
              ) : entry.kind === 'assistant' ? (
                <AssistantBubble key={entry.data.id} data={entry.data} />
              ) : null
            )
          )}
        </div>
      </div>

      {!autoScroll && visibleEntries.length > 0 && (
        <button
          type="button"
          onClick={() => {
            setAutoScroll(true);
            scrollToBottom();
          }}
          title="回到底部"
          className="absolute bottom-4 right-5 flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] shadow-lg hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <ArrowDown className="h-4 w-4" />
        </button>
      )}

      {/* Image Lightbox Modal */}
      {lightboxImage && (
        <div
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative flex max-h-[90vh] max-w-[90vw] flex-col items-center gap-3"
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
