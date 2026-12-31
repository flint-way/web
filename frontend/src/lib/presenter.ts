/**
 * presenter 投影（core/presenter 的 TS 镜像，阶段 1A/1B）。
 *
 * 后端（wasm/server）以 PresenterUpdate 契约发增量：reset 时
 * view 为新一轮权威全量，否则按 patches 对账；snapshot 仅轮次
 * 结束携带；err 非空表示归约失败已出声，前端诚实降级回旧事件
 * 渲染。流式正文/reasoning delta 是热路径，永不进投影——正文与
 * 工具参数走引用制（Ref 只带截断预览），完整内容经原
 * confirm/plan/ask_user 事件回源。
 *
 * 类型与 core/presenter 的 JSON 字段一一对应，改口径先改 core。
 */

export interface PresenterRef {
  kind: string;
  id: string;
  preview?: string;
  size_bytes?: number;
  missing?: boolean;
}

export type ApprovalKind = 'tool' | 'plan';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'timed_out' | 'cancelled';

export interface PendingApproval {
  id: string;
  kind: ApprovalKind;
  tool_name?: string;
  title: string;
  summary?: string;
  args_ref?: PresenterRef;
  risk_tier?: string;
  rememberable?: boolean;
  status: ApprovalStatus;
  reason?: string;
  remembered?: boolean;
  requested_at?: string;
  expires_at?: string;
  resolved_at?: string;
}

export type InputMode = 'steer' | 'inject' | 'followup' | 'preempt';
export type QueuedStatus = 'queued' | 'consumed' | 'deferred' | 'cleared';

export interface QueuedItem {
  id: string;
  mode: InputMode;
  ref?: PresenterRef;
  attachment_refs?: PresenterRef[];
  status: QueuedStatus;
  consumed_how?: 'steered' | 'injected' | 'preempted';
  queued_at?: string;
  resolved_at?: string;
}

export interface PreemptState {
  at?: string;
  step?: number;
  consumed_ids?: string[];
  discarded_partial?: boolean;
  cleared_queue_count?: number;
}

export type StepStatus = 'pending' | 'in_progress' | 'done' | 'failed' | 'skipped';

export interface StepNode {
  id: string;
  parent_id?: string;
  parent_missing?: boolean;
  title: string;
  status: StepStatus;
  detail_ref?: PresenterRef;
  updated_at?: string;
}

export interface ErrorCard {
  id: string;
  category: string;
  title: string;
  suggestion?: string;
  detail_ref?: PresenterRef;
  status_code?: number;
  retryable?: boolean;
  status: 'active' | 'retried' | 'dismissed';
  raised_at?: string;
  resolved_at?: string;
}

export interface AskQuestion {
  id: string;
  question: string;
  options?: string[];
  multi_select?: boolean;
}

export interface AskCard {
  id: string;
  questions: AskQuestion[];
  status: 'pending' | 'answered' | 'cancelled';
  answers?: Record<string, string>;
  asked_at?: string;
  answered_at?: string;
}

export interface ReasoningFold {
  ref?: PresenterRef;
  present?: boolean;
  folded: boolean;
}

export interface TurnMeta {
  session_id?: string;
  turn_id?: string;
  run_id?: string;
  phase: string;
  outcome: string;
  step?: number;
  max_step?: number;
  user_ref?: PresenterRef;
  assistant_ref?: PresenterRef;
  reasoning: ReasoningFold;
  preempt?: PreemptState;
  interrupted?: boolean;
  interrupt_reason?: string;
  deferred_reason?: string;
  started_at?: string;
  finished_at?: string;
}

export interface TurnView extends TurnMeta {
  revision: number;
  approvals?: PendingApproval[];
  queue?: QueuedItem[];
  steps?: StepNode[];
  errors?: ErrorCard[];
  asks?: AskCard[];
  updated_at?: string;
}

export interface TurnViewSnapshot extends Omit<TurnView, 'revision' | 'updated_at'> {
  schema_version: number;
  revision?: number;
  tombstone?: boolean;
  deleted_at?: string;
}

export interface PresenterPatch {
  revision: number;
  op: 'upsert' | 'remove' | 'meta';
  entity: 'turn' | 'approval' | 'queued' | 'step' | 'error' | 'ask';
  id?: string;
  meta?: TurnMeta;
  approval?: PendingApproval;
  queued?: QueuedItem;
  step?: StepNode;
  error?: ErrorCard;
  ask?: AskCard;
}

/** 与 core agent.PresenterUpdate 同契约。 */
export interface PresenterUpdate {
  session_id?: string;
  turn_id?: string;
  run_id?: string;
  revision: number;
  reset?: boolean;
  view?: TurnView;
  patches?: PresenterPatch[];
  snapshot?: TurnViewSnapshot;
  err?: string;
}

export function emptyTurnView(sessionId = '', turnId = ''): TurnView {
  return {
    session_id: sessionId,
    turn_id: turnId,
    revision: 0,
    phase: 'idle',
    outcome: 'running',
    reasoning: { folded: true },
    approvals: [],
    queue: [],
    steps: [],
    errors: [],
    asks: [],
  };
}

function upsertById<T extends { id: string }>(list: T[] | undefined, item: T): T[] {
  const next = list ? [...list] : [];
  const idx = next.findIndex((x) => x.id === item.id);
  if (idx >= 0) next[idx] = item;
  else next.push(item);
  return next;
}

function removeById<T extends { id: string }>(list: T[] | undefined, id: string): T[] {
  return (list || []).filter((x) => x.id !== id);
}

/**
 * 把一批 Patch 应用到本地投影。Revision 跳号（> 本地+1 且本地
 * 已有状态）返回 gap=true：调用方应保留旧视图并标注降级，
 * 不要猜中间状态（全量对账接口待 core 产生端给出）。
 * 旧 revision 的迟到补丁直接忽略（幂等）。
 */
export function applyPresenterUpdate(
  view: TurnView | null,
  update: PresenterUpdate
): { view: TurnView; gap: boolean } {
  if (update.reset && update.view) {
    return { view: normalizeView(update.view), gap: false };
  }
  const base = view || emptyTurnView(update.session_id || '', update.turn_id || '');
  if (update.revision < base.revision) return { view: base, gap: false };
  const gap = base.revision > 0 && update.revision > base.revision + 1;
  let next: TurnView = { ...base, revision: update.revision };
  for (const patch of update.patches || []) {
    if (patch.op === 'meta' && patch.meta) {
      next = { ...next, ...patch.meta, revision: update.revision };
      continue;
    }
    if (patch.op === 'remove' && patch.id) {
      if (patch.entity === 'approval') next = { ...next, approvals: removeById(next.approvals, patch.id) };
      else if (patch.entity === 'queued') next = { ...next, queue: removeById(next.queue, patch.id) };
      else if (patch.entity === 'step') next = { ...next, steps: removeById(next.steps, patch.id) };
      else if (patch.entity === 'error') next = { ...next, errors: removeById(next.errors, patch.id) };
      else if (patch.entity === 'ask') next = { ...next, asks: removeById(next.asks, patch.id) };
      continue;
    }
    if (patch.op !== 'upsert') continue;
    if (patch.entity === 'approval' && patch.approval)
      next = { ...next, approvals: upsertById(next.approvals, patch.approval) };
    else if (patch.entity === 'queued' && patch.queued)
      next = { ...next, queue: upsertById(next.queue, patch.queued) };
    else if (patch.entity === 'step' && patch.step)
      next = { ...next, steps: upsertById(next.steps, patch.step) };
    else if (patch.entity === 'error' && patch.error)
      next = { ...next, errors: upsertById(next.errors, patch.error) };
    else if (patch.entity === 'ask' && patch.ask)
      next = { ...next, asks: upsertById(next.asks, patch.ask) };
  }
  return { view: next, gap };
}

function normalizeView(view: TurnView): TurnView {
  return {
    ...emptyTurnView(view.session_id || '', view.turn_id || ''),
    ...view,
    approvals: view.approvals || [],
    queue: view.queue || [],
    steps: view.steps || [],
    errors: view.errors || [],
    asks: view.asks || [],
  };
}

/**
 * 快照恢复为活投影（历史渲染/刷新后）：待处理审批与反问以
 * 取消结局收口并注明重启恢复，绝不假装仍可批准——与 core
 * TurnViewSnapshot.Restore 默认语义一致。
 */
export function restoreSnapshot(snap: TurnViewSnapshot): TurnView {
  const view = normalizeView({ ...snap, revision: snap.revision || 0 });
  view.approvals = (view.approvals || []).map((a) =>
    a.status === 'pending'
      ? { ...a, status: 'cancelled' as const, reason: a.reason || '重启恢复：原工具调用已失效' }
      : a
  );
  view.asks = (view.asks || []).map((a) =>
    a.status === 'pending' ? { ...a, status: 'cancelled' as const } : a
  );
  if (!view.phase) view.phase = 'idle';
  if (!view.outcome) view.outcome = 'completed';
  return view;
}

/* ---------- 选择器（三端口径一致，不在组件里各写一份） ---------- */

export function pendingApprovals(view: TurnView | null): PendingApproval[] {
  return (view?.approvals || []).filter((a) => a.status === 'pending');
}

export function headApproval(view: TurnView | null): PendingApproval | null {
  return pendingApprovals(view)[0] || null;
}

export function waitingQueue(view: TurnView | null): QueuedItem[] {
  return (view?.queue || []).filter((q) => q.status === 'queued');
}

export function deferredQueue(view: TurnView | null): QueuedItem[] {
  return (view?.queue || []).filter((q) => q.status === 'deferred');
}

/** done 计完成、skipped 不计总数（与 core StepProgress 一致）。 */
export function stepProgress(view: Pick<TurnView, 'steps'> | null): { done: number; total: number } {
  let done = 0;
  let total = 0;
  for (const s of view?.steps || []) {
    if (s.status === 'skipped') continue;
    total++;
    if (s.status === 'done') done++;
  }
  return { done, total };
}

/**
 * 步骤树扁平化为带深度的渲染行：父悬空（parent_missing 或父
 * 不存在）降级为根、状态保留；环/自引用按根处理防死循环。
 */
export function flattenSteps(view: Pick<TurnView, 'steps'> | null): Array<{ step: StepNode; depth: number }> {
  const steps = view?.steps || [];
  const byId = new Map(steps.map((s) => [s.id, s]));
  const children = new Map<string, StepNode[]>();
  const roots: StepNode[] = [];
  for (const s of steps) {
    if (s.parent_id && s.parent_id !== s.id && byId.has(s.parent_id) && !s.parent_missing) {
      const list = children.get(s.parent_id) || [];
      list.push(s);
      children.set(s.parent_id, list);
    } else {
      roots.push(s);
    }
  }
  const out: Array<{ step: StepNode; depth: number }> = [];
  const seen = new Set<string>();
  const walk = (step: StepNode, depth: number) => {
    if (seen.has(step.id)) return;
    seen.add(step.id);
    out.push({ step, depth });
    for (const child of children.get(step.id) || []) walk(child, depth + 1);
  };
  for (const root of roots) walk(root, 0);
  // 环中节点（互为父）不在 roots 里：按根补齐，不丢步骤。
  for (const s of steps) if (!seen.has(s.id)) walk(s, 0);
  return out;
}

/** 引用预览：悬空时占位文案三端一致。 */
export function refPreview(ref?: PresenterRef): string {
  if (!ref) return '';
  if (ref.missing) return '原始内容已删除';
  return ref.preview || '';
}

/**
 * web 端诚实降级清单：投影能表达但 web 形态做不到的事，
 * UI 在相关位置标注「需桌面端」，不假装支持。
 */
export const PRESENTER_WEB_DEGRADATIONS = [
  '审批完整参数只带截断预览回源本会话事件；刷新/切走后历史审批只剩摘要，完整参数需桌面端查看。',
  '快照存浏览器本地（localStorage），清缓存即丢；跨设备历史投影需桌面端。',
  '页面关闭即停：后台主动唤醒、定时任务与审批超时处理需桌面端常驻。',
  '本地文件/命令类工具在浏览器沙箱内不可用，相关审批即使批准也无法在 web 执行，需桌面端。',
] as const;
