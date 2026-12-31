import { extractToolFileTarget, toolBrief } from '@/lib/utils';
import type {
  AssistantTurnData,
  ChatEntry,
  DryRunEventData,
  PlatformCaps,
  PlatformMode,
  ViewMessage,
} from '@/lib/types';

export function computeCaps(mode: PlatformMode, hostAvailable: boolean): PlatformCaps {
  const app = mode === 'desktop';
  const bridged = app && hostAvailable;
  return {
    hostFS: bridged,
    nativeWindow: bridged,
    desktopShell: bridged,
    nativeFiles: bridged,
    appExtra: app,
    allowShell: app,
    unrestrictedFS: app,
    hostBridge: hostAvailable,
  };
}

export function readStoredJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function describeDryRunPhase(ev: DryRunEventData): string {
  const n = ev.commit_count ?? ev.staged?.length ?? 0;
  switch (ev.phase) {
    case 'staged':
      return `已暂存 ${ev.staged?.[0]?.tool ?? '操作'}（${ev.staged?.[0]?.summary ?? ''}）`;
    case 'committing':
      return `开始执行 ${n} 项暂存操作`;
    case 'verify':
      return ev.verify?.ok
        ? `验证通过（${ev.verify.duration_ms}ms）`
        : `验证失败：${ev.verify?.err || 'exit ' + ev.verify?.exit_code}`;
    case 'rollback':
      return `验证失败，已回滚 ${ev.rollback_details?.length ?? 0} 个文件`;
    case 'committed':
      return `提交完成：${n} 项已写入`;
    default:
      return String(ev.phase);
  }
}

/**
 * injected 事件是否意味着上一轮被打断：steer/preempt 都是插话打断；
 * inject/followup 是正常排队注入，上一轮算完成。旧后端不带 mode 时，
 * 主人模式下发出的插话（web 唯一入队路径）同样按打断处理。
 */
export function isInterruptedInjection(mode: unknown, masterMode: boolean): boolean {
  if (mode === 'steer' || mode === 'preempt') return true;
  if (mode === 'inject' || mode === 'followup') return false;
  return masterMode;
}

// core 落盘半截回复时追加的标记（loop.go）：[已打断]=抢占、
// [已转向处理新指示]=steer、[已中断]=手动停止。历史重载时据此恢复状态，
// 否则切走再切回，被打断的空正文回复又会显示成「已完成」。
const INTERRUPTED_MARKERS = ['[已打断]', '[已转向处理新指示]'];
const ABORTED_MARKERS = ['[已中断]'];

function finalizeHistoryTurn(turn: AssistantTurnData, followedByUser: boolean): AssistantTurnData {
  const trimmed = turn.content.trimEnd();
  for (const marker of [...INTERRUPTED_MARKERS, ...ABORTED_MARKERS]) {
    if (trimmed.endsWith(marker)) {
      return {
        ...turn,
        content: trimmed.slice(0, -marker.length).trimEnd(),
        status: 'aborted',
        interrupted: INTERRUPTED_MARKERS.includes(marker),
      };
    }
  }
  if (!trimmed) {
    // 无正文的 assistant 轮次不可能是正常完成（core 对空响应报错）：
    // 后面跟着新用户消息说明是被插话打断，位于末尾则是被停止。
    return { ...turn, status: 'aborted', interrupted: followedByUser };
  }
  return turn;
}

export function mapHistoryMessages(msgs: ViewMessage[]): ChatEntry[] {
  const out: ChatEntry[] = [];
  let userTurnCount = 0;
  let lastUserTurnIndex = -1;
  let lastUserPrompt = '';
  let lastUserAttachments: ViewMessage['attachments'] = [];
  let pendingTurn: AssistantTurnData | null = null;

  const flushPending = (followedByUser = false) => {
    if (pendingTurn) {
      out.push({ kind: 'assistant', data: finalizeHistoryTurn(pendingTurn, followedByUser) });
      pendingTurn = null;
    }
  };

  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === 'user') {
      flushPending(true);
      lastUserTurnIndex = userTurnCount;
      userTurnCount += 1;
      lastUserPrompt = m.content || '';
      lastUserAttachments = m.attachments || [];
      out.push({
        kind: 'user',
        data: {
          id: `hist_u_${i}`,
          content: lastUserPrompt,
          attachments: lastUserAttachments,
          turnIndex: lastUserTurnIndex,
        },
      });
    } else if (m.role === 'assistant') {
      if (!pendingTurn) {
        pendingTurn = {
          id: `hist_a_${i}`,
          turnIndex: lastUserTurnIndex >= 0 ? lastUserTurnIndex : undefined,
          promptForRetry: lastUserPrompt,
          attachmentsForRetry: lastUserAttachments,
          reasoning: '',
          content: '',
          toolGroups: [],
          retries: [],
          status: 'done',
          startedAt: Date.now(),
        };
      }
      if (m.reasoning) {
        pendingTurn.reasoning += (pendingTurn.reasoning ? '\n\n' : '') + m.reasoning;
      }
      if (m.tool_calls && m.tool_calls.length > 0) {
        for (const tc of m.tool_calls) {
          const name = tc.function?.name || 'tool';
          const args = tc.function?.arguments || '{}';
          const target = extractToolFileTarget(name, args);
          const key = target ? `${name}:${target.path}` : `single:${tc.id || Math.random()}`;
          let grp = target ? pendingTurn.toolGroups.find((g) => g.key === key) : undefined;
          if (!grp) {
            grp = { key, name, filePath: target?.path, calls: [] };
            pendingTurn.toolGroups.push(grp);
          }
          grp.calls.push({
            id: tc.id || `tc_${Math.random()}`,
            name,
            arguments: args,
            phase: 'done',
            brief: toolBrief(args, name),
            startedAt: Date.now(),
          });
        }
      }
      if (m.content) {
        pendingTurn.content += (pendingTurn.content ? '\n\n' : '') + m.content;
      }
    }
  }
  flushPending();
  return out;
}
