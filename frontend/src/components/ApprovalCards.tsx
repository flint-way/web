import { useMemo, useState } from 'react';
import { Bell, ChevronDown, ClipboardCheck, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { useFlintway } from '@/store/useFlintwayStore';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import { cn, formatMaybeJSON } from '@/lib/utils';
import type { ProactiveMessageData } from '@/lib/types';

const CARD_CLASS =
  'fw-msg-in rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)]';

/** 主动唤醒消息：中性卡面，仅用小标签与图标作琥珀强调。 */
export function ProactiveCard({ data }: { data: ProactiveMessageData }) {
  const time = data.at
    ? new Date(data.at).toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
  return (
    <div className={CARD_CLASS}>
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
          <Bell className="h-3 w-3" />
          主动消息
        </span>
        {data.title && (
          <span className="text-[13px] font-medium text-[var(--text-primary)]">{data.title}</span>
        )}
        {time && <span className="ml-auto text-[10px] text-[var(--text-muted)]">{time}</span>}
      </div>
      {data.body && (
        <div className="text-[13px] leading-relaxed text-[var(--text-secondary)]">
          <MarkdownRenderer content={data.body} />
        </div>
      )}
    </div>
  );
}

type ParsedArgs = Record<string, unknown>;

function parseArgs(raw: string): ParsedArgs | null {
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as ParsedArgs)
      : null;
  } catch {
    return null;
  }
}

function textArg(args: ParsedArgs | null, keys: string[]): string {
  if (!args) return '';
  for (const key of keys) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  }
  return '';
}

function truncate(value: string, max = 120): string {
  const oneLine = value.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

function contentSummary(value: string): string {
  if (!value) return '';
  const lines = value.split('\n').length;
  return `${lines} 行 · ${value.length.toLocaleString()} 字符`;
}

function summarizeConfirm(name: string, rawArgs: string) {
  const args = parseArgs(rawArgs);
  const path = textArg(args, ['path', 'file_path', 'filepath', 'filename', 'file', 'target']);
  const mode = textArg(args, ['mode', 'operation', 'action']);
  const command = textArg(args, ['command', 'cmd', 'script']);
  const url = textArg(args, ['url', 'uri', 'href']);
  const query = textArg(args, ['query', 'keyword', 'keywords', 'search']);
  const content = textArg(args, ['content', 'text', 'body', 'new_text', 'replacement']);
  const patch = textArg(args, ['patch', 'diff', 'unified_diff']);
  const oldText = textArg(args, ['old_text', 'oldText', 'search_text', 'find']);
  const normalized = name.toLowerCase();
  const details: Array<[string, string]> = [];

  let action = `运行工具 ${name}`;
  let impact = '执行前需要你的确认。';

  if (/(write|edit|patch|create|save).*file|file.*(write|edit|patch|create|save)/.test(normalized)) {
    const verb = /create/.test(normalized) || /create|new/.test(mode)
      ? '创建文件'
      : /append/.test(mode)
        ? '追加写入文件'
        : /overwrite|replace/.test(mode)
          ? '覆盖文件'
          : '修改文件';
    action = path ? `${verb} ${path}` : verb;
    impact = '这会改变工作区中的文件内容。';
    if (mode) details.push(['写入方式', ({ patch: '补丁修改', overwrite: '覆盖写入', append: '追加写入', create: '新建文件' } as Record<string,string>)[mode.toLowerCase()] || mode]);
  } else if (/(delete|remove|unlink)/.test(normalized)) {
    action = path ? `删除 ${path}` : '删除文件或资源';
    impact = '删除后可能无法直接恢复，请确认目标无误。';
  } else if (/(shell|exec|command|terminal|run_command)/.test(normalized)) {
    action = command ? `运行命令：${truncate(command, 100)}` : '运行一条命令';
    impact = '命令将在当前环境中执行，可能修改文件或系统状态。';
  } else if (/(read|open|cat).*file|file.*(read|open)/.test(normalized)) {
    action = path ? `读取文件 ${path}` : '读取文件';
    impact = '只读取内容，不会修改文件。';
  } else if (/(fetch|request|http|url)/.test(normalized)) {
    action = url ? `访问 ${truncate(url, 100)}` : '访问外部地址';
    impact = '将向外部地址发送请求并读取返回内容。';
  } else if (/(search|query)/.test(normalized)) {
    action = query ? `搜索“${truncate(query, 80)}”` : '执行搜索';
    impact = '将使用给定关键词检索信息。';
  } else if (path) {
    action = `对 ${path} 执行 ${name}`;
  } else if (command) {
    action = `运行命令：${truncate(command, 100)}`;
  } else if (url) {
    action = `访问 ${truncate(url, 100)}`;
  } else if (query) {
    action = `搜索“${truncate(query, 80)}”`;
  }

  if (path && !action.includes(path)) details.push(['路径', path]);
  if (content) details.push(['内容规模', contentSummary(content)]);
  if (oldText) details.push(['替换原文', contentSummary(oldText)]);
  if (patch) {
    const added = patch.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++')).length;
    const removed = patch.split('\n').filter((line) => line.startsWith('-') && !line.startsWith('---')).length;
    details.push(['变更规模', `+${added} / -${removed} 行`]);
  }

  // 补少量可读的关键参数，避免把完整 JSON 摊给用户。
  if (args) {
    const skip = new Set([
      'path', 'file_path', 'filepath', 'filename', 'file', 'target', 'mode', 'operation', 'action',
      'command', 'cmd', 'script', 'url', 'uri', 'href', 'query', 'keyword', 'keywords', 'search',
      'content', 'text', 'body', 'new_text', 'replacement', 'patch', 'diff', 'unified_diff',
      'old_text', 'oldText', 'search_text', 'find',
    ]);
    for (const [key, value] of Object.entries(args)) {
      if (details.length >= 4 || skip.has(key)) continue;
      if (typeof value === 'string' && value.trim() && value.length <= 80) {
        details.push([key, truncate(value, 80)]);
      } else if (typeof value === 'number' || typeof value === 'boolean') {
        details.push([key, String(value)]);
      }
    }
  }

  const looksLikeDiff = /(^|\n)(diff --git|@@ |--- |\+\+\+ )/.test(patch);
  return { action, impact, details, diff: looksLikeDiff ? patch : '' };
}

function tierBadgeClass(tier: string): string {
  const normalized = tier.toUpperCase();
  if (normalized.includes('L3') || normalized.includes('FORBIDDEN')) {
    return 'bg-[var(--danger)]/12 text-[var(--danger)]';
  }
  if (normalized.includes('L2')) {
    return 'bg-[var(--accent-soft)] text-[var(--accent)]';
  }
  return 'bg-[var(--bg-elevated)] text-[var(--text-muted)]';
}

/** 工具调用审批卡片：先讲人话，原始参数默认折叠。 */
export function ConfirmCard() {
  const { pendingConfirm, submitConfirm } = useFlintway();
  const [submitting, setSubmitting] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const summary = useMemo(
    () => (pendingConfirm ? summarizeConfirm(pendingConfirm.name, pendingConfirm.arguments) : null),
    [pendingConfirm]
  );
  if (!pendingConfirm || !summary) return null;

  const act = async (approved: boolean, alwaysAllow = false) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await submitConfirm(approved, alwaysAllow);
    } finally {
      setSubmitting(false);
    }
  };

  const tier = pendingConfirm.tier_label || pendingConfirm.tier || '';

  return (
    <div className={CARD_CLASS}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <ShieldAlert className="h-4 w-4 text-[var(--accent)]" />
        <span className="text-xs font-semibold text-[var(--text-primary)]">需要确认</span>
        <span className="font-mono text-[11px] text-[var(--text-muted)]">{pendingConfirm.name}</span>
        {tier && (
          <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-medium', tierBadgeClass(tier))}>
            {tier}
          </span>
        )}
      </div>

      <div className="text-[13.5px] font-medium leading-relaxed text-[var(--text-primary)]">
        {summary.action}
      </div>
      <div className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
        {summary.impact}{pendingConfirm.reason && !/风控|阈值|tier/i.test(pendingConfirm.reason) ? ` ${pendingConfirm.reason}` : ''}
      </div>

      {summary.details.length > 0 && (
        <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[11px] leading-relaxed">
          {summary.details.map(([label, value]) => (
            <div key={`${label}-${value}`} className="flex min-w-0 items-baseline gap-1.5">
              <dt className="shrink-0 text-[var(--text-muted)]">{label}</dt>
              <dd className="min-w-0 break-all font-mono text-[var(--text-secondary)]">{value}</dd>
            </div>
          ))}
        </dl>
      )}

      {summary.diff && (
        <pre className="mt-3 max-h-44 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
          {summary.diff.split('\n').slice(0, 80).map((line, index) => (
            <span
              key={index}
              className={cn(
                'block whitespace-pre-wrap break-all',
                line.startsWith('+') && !line.startsWith('+++') && 'text-emerald-400/90',
                line.startsWith('-') && !line.startsWith('---') && 'text-[var(--danger)]/90'
              )}
            >
              {line || ' '}
            </span>
          ))}
        </pre>
      )}

      {pendingConfirm.arguments && (
        <div className="mt-3">
          <button
            type="button"
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((open) => !open)}
            className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[11px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <ChevronDown
              className={cn('h-3.5 w-3.5 transition-transform', detailsOpen && 'rotate-180')}
            />
            {detailsOpen ? '收起详情' : '查看详情'}
          </button>
          {detailsOpen && (
            <pre className="mt-2 max-h-40 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {formatMaybeJSON(pendingConfirm.arguments)}
            </pre>
          )}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          disabled={submitting}
          onClick={() => void act(false)}
          className="rounded-lg px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
        >
          拒绝
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={() => void act(true, true)}
          className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
        >
          本会话总是允许
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={() => void act(true)}
          className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-fg)] shadow-xs transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40 cursor-pointer"
        >
          允许一次
        </button>
      </div>
    </div>
  );
}

/** 计划审批卡片（pendingPlan）：批准执行 / 带反馈提出修改。 */
export function PlanApprovalCard() {
  const { pendingPlan, submitPlan } = useFlintway();
  const [feedback, setFeedback] = useState('');
  const [submitting, setSubmitting] = useState(false);
  if (!pendingPlan) return null;

  const act = async (approved: boolean) => {
    if (submitting) return;
    if (!approved && !feedback.trim()) {
      toast.warning('请先写下修改意见，或直接批准执行');
      return;
    }
    setSubmitting(true);
    try {
      await submitPlan(approved, feedback.trim());
      setFeedback('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={CARD_CLASS}>
      <div className="mb-2 flex items-center gap-2">
        <ClipboardCheck className="h-4 w-4 text-[var(--accent)]" />
        <span className="text-xs font-semibold text-[var(--text-primary)]">计划待确认</span>
        {pendingPlan.phase && (
          <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]">
            {pendingPlan.phase}
          </span>
        )}
      </div>
      {pendingPlan.plan && (
        <div className="mb-3 max-h-72 overflow-auto text-[13px] leading-relaxed">
          <MarkdownRenderer content={pendingPlan.plan} />
        </div>
      )}
      <input
        type="text"
        value={feedback}
        onChange={(e) => setFeedback(e.target.value)}
        placeholder="修改意见（可选，提出修改时必填）"
        className="mb-3 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          disabled={submitting}
          onClick={() => void act(false)}
          className="rounded-lg px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
        >
          提出修改
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={() => void act(true)}
          className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--accent-fg)] shadow-xs transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-40 cursor-pointer"
        >
          批准执行
        </button>
      </div>
    </div>
  );
}
