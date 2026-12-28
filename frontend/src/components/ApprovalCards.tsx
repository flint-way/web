import { useState } from 'react';
import { Bell, ClipboardCheck, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { useFlintway } from '@/store/useFlintwayStore';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import { formatMaybeJSON } from '@/lib/utils';
import type { ProactiveMessageData } from '@/lib/types';

/** 主动唤醒消息：与普通回复区分的标识样式，内嵌在对话流中。 */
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
    <div className="fw-msg-in rounded-2xl border border-[var(--accent)]/35 bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)]">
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

/** 工具调用审批卡片（pendingConfirm）：允许一次 / 本会话总是允许 / 拒绝。 */
export function ConfirmCard() {
  const { pendingConfirm, submitConfirm } = useFlintway();
  const [submitting, setSubmitting] = useState(false);
  if (!pendingConfirm) return null;

  const act = async (approved: boolean, alwaysAllow = false) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await submitConfirm(approved, alwaysAllow);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fw-msg-in rounded-2xl border border-[var(--danger)]/35 bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)]">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <ShieldAlert className="h-4 w-4 text-[var(--danger)]" />
        <span className="text-xs font-semibold text-[var(--danger)]">工具审批</span>
        <span className="font-mono text-xs font-medium text-[var(--text-primary)]">
          {pendingConfirm.name}
        </span>
        {(pendingConfirm.tier_label || pendingConfirm.tier) && (
          <span className="rounded-full bg-[var(--danger)]/12 px-2 py-0.5 text-[10px] text-[var(--danger)]">
            {pendingConfirm.tier_label || pendingConfirm.tier}
          </span>
        )}
      </div>
      {pendingConfirm.reason && (
        <div className="mb-2 text-xs leading-relaxed text-[var(--text-secondary)]">
          {pendingConfirm.reason}
        </div>
      )}
      {pendingConfirm.arguments && (
        <pre className="mb-3 max-h-40 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-base)] px-3 py-2 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
          {formatMaybeJSON(pendingConfirm.arguments)}
        </pre>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          disabled={submitting}
          onClick={() => void act(false)}
          className="rounded-lg px-3 py-1.5 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--danger)]/12 hover:text-[var(--danger)] disabled:opacity-40 cursor-pointer"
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
    <div className="fw-msg-in rounded-2xl border border-[var(--accent)]/40 bg-[var(--bg-surface)] p-4 shadow-[var(--shadow-card)]">
      <div className="mb-2 flex items-center gap-2">
        <ClipboardCheck className="h-4 w-4 text-[var(--accent)]" />
        <span className="text-xs font-semibold text-[var(--accent-hover)]">计划待确认</span>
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
