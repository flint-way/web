# web presenter 投影接入

审批卡、排队/打断、步骤树、错误卡走 core `presenter` 语义投影，
web 不再各写一份状态机映射。

## 数据流

```
core agent 离散事件/交互钩子
  → agent.PresenterBridge（EnablePresenter，internal/presenterwire 装配）
  → PresenterUpdate{reset/view/patches/snapshot/err}，流事件名 presenter
  → 前端 lib/presenter.ts applyPresenterUpdate 对账本地 TurnView
  → 审批卡（队首）/ 队列条（waiting）/ 步骤树 / 错误卡薄渲染
```

- wasm 与 server 两种形态共用 `internal/presenterwire.Attach`，
  在每条聊天流的 runner 上启用桥并转发增量，流结束退订。
- 冷热分离：流式正文/reasoning delta 永不进投影，仍走
  `chunk`/`reasoning` 事件；投影只带离散语义状态。
- 引用制：工具参数/计划全文只带截断预览（`args_ref.preview`），
  完整内容经原 `confirm`/`plan`/`ask_user` 事件回源。审批 ID =
  工具 call ID，前端按 `tool_call_id` 对账；计划/反问按队首对账。
- `rememberable` 由投影决定：L2_CRITICAL 不提供「本会话总是允许」。
- 轮次结束快照随 `PresenterUpdate.snapshot` 发给前端，存
  localStorage（每会话一份，最多 20 个会话），刷新/切回恢复
  历史投影；待处理审批恢复时收口为取消，不假装仍可批准。
- 归约失败（`err`）或 revision 跳号时前端标注「投影降级」并
  回退旧事件渲染（`steps`/`injected` 兼容路径保留）。

## 诚实降级（web 做不到、需桌面端）

- 审批完整参数只回源本会话事件；刷新/切走后历史审批只剩摘要，
  完整参数需桌面端查看（卡片内已标注）。
- 快照存浏览器本地，清缓存即丢；跨设备历史投影需桌面端。
  core 快照落盘（sqlite Store）在 web 形态无本地库时不启用，
  不假装落盘。
- 页面关闭即停：后台主动唤醒、定时任务与审批超时处理需
  桌面端常驻。
- 本地文件/命令类工具在浏览器沙箱内不可用，相关审批即使批准
  也无法在 web 执行，需桌面端。
- 步骤树父子关系待 core `TaskStep` 给出 `parent_id`；当前均为
  根节点按位置派生 ID，前端树渲染已就绪，父悬空降级为根。

## 对接假设（core 产生端并行中）

- 按 core 现有 `agent.PresenterUpdate` / `EnablePresenter` /
  `SubscribePresenter` 类型对接；`go.mod` 以 `replace` 指向同级
  core 仓库。core 合入 presenter 并 bump 版本后删除 replace，
  前端契约不变。
- 错误卡分类由 core 桥按模型错误分类填充；web 不再自造分类。
