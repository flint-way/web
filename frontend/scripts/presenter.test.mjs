// presenter 投影纯函数测试：node --test scripts/presenter.test.mjs
// （Node >=22 直接剥离 TS 类型导入 src/lib/presenter.ts）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPresenterUpdate,
  restoreSnapshot,
  headApproval,
  waitingQueue,
  stepProgress,
  flattenSteps,
} from '../src/lib/presenter.ts';

const reset = {
  revision: 1,
  reset: true,
  view: {
    session_id: 's1',
    turn_id: 't1',
    revision: 1,
    phase: 'thinking',
    outcome: 'running',
    reasoning: { folded: true },
  },
};

test('reset 全量 + patch 对账 + 队首审批', () => {
  let { view, gap } = applyPresenterUpdate(null, reset);
  assert.equal(gap, false);
  ({ view } = applyPresenterUpdate(view, {
    revision: 2,
    patches: [
      {
        revision: 2, op: 'upsert', entity: 'approval', id: 'cfm_1',
        approval: { id: 'cfm_1', kind: 'tool', tool_name: 'write_file', title: '修改文件', status: 'pending', rememberable: true },
      },
      {
        revision: 2, op: 'upsert', entity: 'approval', id: 'cfm_2',
        approval: { id: 'cfm_2', kind: 'tool', tool_name: 'run_command', title: '运行命令', status: 'pending', rememberable: false },
      },
      { revision: 2, op: 'meta', entity: 'turn', meta: { phase: 'waiting_confirm', outcome: 'running', reasoning: { folded: true } } },
    ],
  }));
  assert.equal(view.phase, 'waiting_confirm');
  assert.equal(headApproval(view).id, 'cfm_1');

  ({ view } = applyPresenterUpdate(view, {
    revision: 3,
    patches: [{
      revision: 3, op: 'upsert', entity: 'approval', id: 'cfm_1',
      approval: { id: 'cfm_1', kind: 'tool', tool_name: 'write_file', title: '修改文件', status: 'approved', remembered: true },
    }],
  }));
  assert.equal(headApproval(view).id, 'cfm_2');
  assert.equal(view.approvals[0].status, 'approved');
});

test('revision 跳号报 gap、迟到补丁忽略', () => {
  const { view } = applyPresenterUpdate(null, reset);
  const jumped = applyPresenterUpdate(view, { revision: 5, patches: [] });
  assert.equal(jumped.gap, true);
  const stale = applyPresenterUpdate(jumped.view, {
    revision: 3,
    patches: [{ revision: 3, op: 'upsert', entity: 'step', id: 'step-0', step: { id: 'step-0', title: '旧', status: 'done' } }],
  });
  assert.equal(stale.view.steps.length, 0);
});

test('排队/打断 meta 与 remove', () => {
  let { view } = applyPresenterUpdate(null, reset);
  ({ view } = applyPresenterUpdate(view, {
    revision: 2,
    patches: [
      { revision: 2, op: 'upsert', entity: 'queued', id: 'q-1', queued: { id: 'q-1', mode: 'preempt', status: 'queued', ref: { kind: 'message', id: 'q-1', preview: '停' } } },
    ],
  }));
  assert.equal(waitingQueue(view).length, 1);
  ({ view } = applyPresenterUpdate(view, {
    revision: 3,
    patches: [
      { revision: 3, op: 'upsert', entity: 'queued', id: 'q-1', queued: { id: 'q-1', mode: 'preempt', status: 'consumed', consumed_how: 'preempted' } },
      { revision: 3, op: 'meta', entity: 'turn', meta: { phase: 'preempting', outcome: 'running', reasoning: { folded: true }, preempt: { consumed_ids: ['q-1'], discarded_partial: true }, interrupted: true } },
    ],
  }));
  assert.equal(waitingQueue(view).length, 0);
  assert.equal(view.preempt.discarded_partial, true);
  assert.equal(view.interrupted, true);
});

test('步骤树扁平化：父子/悬空/环 + 进度口径', () => {
  const view = {
    revision: 1, phase: 'tooling', outcome: 'running', reasoning: { folded: true },
    steps: [
      { id: 'a', title: '父', status: 'in_progress' },
      { id: 'b', parent_id: 'a', title: '子', status: 'done' },
      { id: 'c', parent_id: 'missing', parent_missing: true, title: '悬空', status: 'skipped' },
      { id: 'd', parent_id: 'e', title: '环1', status: 'pending' },
      { id: 'e', parent_id: 'd', title: '环2', status: 'pending' },
    ],
  };
  const rows = flattenSteps(view);
  assert.equal(rows.length, 5);
  assert.equal(rows.find((r) => r.step.id === 'b').depth, 1);
  assert.equal(rows.find((r) => r.step.id === 'c').depth, 0);
  assert.deepEqual(stepProgress(view), { done: 1, total: 4 });
});

test('快照恢复：待处理审批收口取消', () => {
  const view = restoreSnapshot({
    schema_version: 1, turn_id: 't1', phase: 'waiting_confirm', outcome: 'running',
    reasoning: { folded: true },
    approvals: [{ id: 'cfm_1', kind: 'tool', title: 'x', status: 'pending' }],
    asks: [{ id: 'ask_1', questions: [{ id: 'q0', question: '?' }], status: 'pending' }],
    queue: [{ id: 'q-1', mode: 'followup', status: 'deferred' }],
  });
  assert.equal(view.approvals[0].status, 'cancelled');
  assert.match(view.approvals[0].reason, /重启恢复/);
  assert.equal(view.asks[0].status, 'cancelled');
  assert.equal(view.queue[0].status, 'deferred');
});
