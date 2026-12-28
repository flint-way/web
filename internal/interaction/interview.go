package interaction

// 反问式需求摸底服务：接 core/interview Session 状态机，与传输无关。
//
// 契约（server HTTP 与 wasm RPC 共用同一 JSON 形态）：
//
//	Start(goal, sessionID) / Answer(id, value) / JustDoIt(id)
//	  -> {interview_id, stage, question?, sheet?, plan?, degraded?}
//	     question = {decision_id, question, why, options:[{id,label,
//	     description}], terms, remaining, default}
//	ConfirmPlan(id, approved, feedback)
//	  -> 确认：stage=ready + execution_prompt（可直接发给 agent 执行）
//	     否决：按 feedback 重新规划，stage 回到 confirming
//
// Planner 用 Completer 生成 JSON 决策点/计划；无模型配置、调用失败或
// JSON 解析失败时用内置通用决策点 + interview.DefaultPlan 兜底，响应
// 标注 degraded:true，保证无 key/离线也能走通流程。
// 会话内存存储，并经 Snapshot 序列化到注入的 InterviewStore
// （server: 配置目录文件；wasm: IndexedDB 持久化回调），可中断续问。

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/flint-way/core/interview"
)

// InterviewStore 是访谈快照的整表持久化接口（JSON map）。
// Load 返回 nil, nil 表示无存量；Save 为 best-effort，失败只记日志。
type InterviewStore interface {
	Load() ([]byte, error)
	Save(data []byte) error
}

// MemoryInterviewStore 内存实现（wasm 未接持久化时的默认/测试用）。
type MemoryInterviewStore struct {
	mu   sync.Mutex
	data []byte
}

func (m *MemoryInterviewStore) Load() ([]byte, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]byte(nil), m.data...), nil
}

func (m *MemoryInterviewStore) Save(data []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.data = append([]byte(nil), data...)
	return nil
}

// 错误分类，传输层据此映射状态码（HTTP 400/404/409，wasm RPC error 文案）。
var (
	ErrInterviewNotFound = errors.New("访谈会话不存在或已过期")
	ErrInterviewInvalid  = errors.New("访谈请求参数不合法")
)

// ConflictError 表示当前阶段不允许该操作。
type ConflictError struct{ Stage string }

func (e *ConflictError) Error() string { return "当前阶段不能执行该操作: " + e.Stage }

type interviewEntry struct {
	mu        sync.Mutex // Session 非并发安全，串行驱动
	session   *interview.Session
	sessionID string
	degraded  bool
}

// InterviewService 是 interview 的共享服务层。
type InterviewService struct {
	completer Completer
	store     InterviewStore

	mu      sync.Mutex
	entries map[string]*interviewEntry
	loaded  bool
	seq     uint64
}

func NewInterviewService(completer Completer, store InterviewStore) *InterviewService {
	if store == nil {
		store = &MemoryInterviewStore{}
	}
	return &InterviewService{
		completer: completer,
		store:     store,
		entries:   map[string]*interviewEntry{},
	}
}

// Restore 直接注入存量快照 JSON（wasm init 水合用），等价于 store.Load 的内容。
func (s *InterviewService) Restore(data []byte) {
	if len(data) == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.loaded = true
	s.loadLocked(data)
}

type persistedInterview struct {
	Snapshot  json.RawMessage `json:"snapshot"`
	SessionID string          `json:"session_id,omitempty"`
	Degraded  bool            `json:"degraded,omitempty"`
}

func (s *InterviewService) ensureLoadedLocked() {
	if s.loaded {
		return
	}
	s.loaded = true
	raw, err := s.store.Load()
	if err != nil || len(raw) == 0 {
		return
	}
	s.loadLocked(raw)
}

func (s *InterviewService) loadLocked(raw []byte) {
	var file map[string]persistedInterview
	if json.Unmarshal(raw, &file) != nil {
		return
	}
	for id, p := range file {
		entry := &interviewEntry{sessionID: p.SessionID, degraded: p.Degraded}
		sess, err := interview.RestoreSnapshot(p.Snapshot, s.config(entry))
		if err != nil {
			continue
		}
		entry.session = sess
		s.entries[id] = entry
	}
}

// persist 把全部会话快照写入 store（只保留最近更新的 100 个）。
func (s *InterviewService) persist() {
	s.mu.Lock()
	entries := make([]*interviewEntry, 0, len(s.entries))
	for _, e := range s.entries {
		entries = append(entries, e)
	}
	s.mu.Unlock()

	type entryAt struct {
		entry     *interviewEntry
		updatedAt time.Time
	}
	stamped := make([]entryAt, 0, len(entries))
	for _, e := range entries {
		e.mu.Lock()
		stamped = append(stamped, entryAt{e, e.session.UpdatedAt})
		e.mu.Unlock()
	}
	sort.Slice(stamped, func(i, j int) bool { return stamped[i].updatedAt.After(stamped[j].updatedAt) })
	if len(stamped) > 100 {
		stamped = stamped[:100]
	}
	file := make(map[string]persistedInterview, len(stamped))
	for _, st := range stamped {
		e := st.entry
		e.mu.Lock()
		snap, err := e.session.Snapshot()
		degraded := e.degraded
		e.mu.Unlock()
		if err != nil {
			continue
		}
		file[e.session.ID] = persistedInterview{Snapshot: snap, SessionID: e.sessionID, Degraded: degraded}
	}
	raw, err := json.Marshal(file)
	if err != nil {
		return
	}
	if err := s.store.Save(raw); err != nil {
		slog.Warn("interview 快照持久化失败", "err", err)
	}
}

func (s *InterviewService) get(id string) *interviewEntry {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureLoadedLocked()
	return s.entries[strings.TrimSpace(id)]
}

// ---------------------------------------------------------------------------
// Planner
// ---------------------------------------------------------------------------

func (s *InterviewService) config(entry *interviewEntry) interview.Config {
	return interview.Config{
		Planner: interview.PlannerFuncs{
			OnDecompose: s.decomposeGoal(entry),
			OnMakePlan:  s.makePlan(entry),
		},
		MaxQuestions: 8,
	}
}

func (s *InterviewService) decomposeGoal(entry *interviewEntry) func(ctx context.Context, goal string) ([]interview.DecisionPoint, error) {
	return func(ctx context.Context, goal string) ([]interview.DecisionPoint, error) {
		if s.completer != nil && s.completer.Configured() {
			points, err := s.modelDecompose(ctx, goal)
			if err == nil && len(points) > 0 {
				return points, nil
			}
			slog.Warn("interview 模型拆解决策点失败，降级为通用决策点", "err", err)
		}
		entry.degraded = true
		return fallbackDecisionPoints(goal), nil
	}
}

func (s *InterviewService) makePlan(entry *interviewEntry) func(ctx context.Context, sheet *interview.RequirementSheet) (*interview.Plan, error) {
	return func(ctx context.Context, sheet *interview.RequirementSheet) (*interview.Plan, error) {
		if s.completer != nil && s.completer.Configured() {
			feedback := ""
			if entry.session != nil {
				feedback = entry.session.Feedback
			}
			plan, err := s.modelMakePlan(ctx, sheet, feedback)
			if err == nil && plan != nil && len(plan.Steps) > 0 {
				return plan, nil
			}
			slog.Warn("interview 模型生成计划失败，降级为模板计划", "err", err)
		}
		entry.degraded = true
		return interview.DefaultPlan(sheet), nil
	}
}

const decomposeSystemPrompt = `你是一个需求摸底助手。用户给出一个模糊目标，你要拆出真正影响结果的关键决策点，逐个向用户确认。
只输出 JSON，不要任何解释文字，格式：
{"points":[{"id":"英文小写下划线id","question":"问题","why":"为什么要问（一句话）","importance":10,"options":[{"id":"选项id","label":"选项文案","description":"选它意味着什么（通俗话）"}],"terms":{"术语":"通俗解释"},"default":"默认选项id"}]}
要求：3-6 个决策点，按重要性从高到低（importance 越大越重要）；每个问题 2-5 个选项；问题面向不熟悉该领域的用户，术语必须附通俗解释；default 必须是某个选项的 id。`

func (s *InterviewService) modelDecompose(ctx context.Context, goal string) ([]interview.DecisionPoint, error) {
	out, err := s.completer.Complete(ctx, decomposeSystemPrompt, "目标："+goal)
	if err != nil {
		return nil, err
	}
	raw := extractJSON(out)
	if raw == "" {
		return nil, errors.New("模型输出中没有 JSON")
	}
	type optJSON struct {
		ID          string `json:"id"`
		Label       string `json:"label"`
		Description string `json:"description"`
		Explanation string `json:"explanation"`
	}
	type pointJSON struct {
		ID         string            `json:"id"`
		Question   string            `json:"question"`
		Why        string            `json:"why"`
		Importance int               `json:"importance"`
		Options    []optJSON         `json:"options"`
		Terms      map[string]string `json:"terms"`
		Default    string            `json:"default"`
	}
	var points []pointJSON
	if strings.HasPrefix(raw, "[") {
		if err := json.Unmarshal([]byte(raw), &points); err != nil {
			return nil, err
		}
	} else {
		var wrap struct {
			Points    []pointJSON `json:"points"`
			Decisions []pointJSON `json:"decisions"`
		}
		if err := json.Unmarshal([]byte(raw), &wrap); err != nil {
			return nil, err
		}
		points = wrap.Points
		if len(points) == 0 {
			points = wrap.Decisions
		}
	}
	seen := map[string]bool{}
	result := make([]interview.DecisionPoint, 0, len(points))
	for _, p := range points {
		id := strings.TrimSpace(p.ID)
		question := strings.TrimSpace(p.Question)
		if id == "" || question == "" || seen[id] {
			continue
		}
		seen[id] = true
		dp := interview.DecisionPoint{
			ID:         id,
			Question:   question,
			Why:        strings.TrimSpace(p.Why),
			Importance: p.Importance,
			Terms:      p.Terms,
			Default:    strings.TrimSpace(p.Default),
		}
		for _, o := range p.Options {
			if strings.TrimSpace(o.ID) == "" || strings.TrimSpace(o.Label) == "" {
				continue
			}
			expl := strings.TrimSpace(o.Description)
			if expl == "" {
				expl = strings.TrimSpace(o.Explanation)
			}
			dp.Options = append(dp.Options, interview.Option{
				ID:          strings.TrimSpace(o.ID),
				Label:       strings.TrimSpace(o.Label),
				Explanation: expl,
			})
			if len(dp.Options) >= 5 {
				break
			}
		}
		if dp.Default == "" && len(dp.Options) > 0 {
			dp.Default = dp.Options[0].ID
		}
		result = append(result, dp)
		if len(result) >= 8 {
			break
		}
	}
	if len(result) == 0 {
		return nil, errors.New("模型未产出有效决策点")
	}
	return result, nil
}

const planSystemPrompt = `你是一个实施计划助手。根据需求单生成结构化实施计划，只输出 JSON，不要任何解释文字，格式：
{"goal":"目标","in_scope":["要做的事"],"out_of_scope":["明确不做的事"],"steps":[{"title":"步骤标题","detail":"怎么做","acceptance":"这一步怎么验收"}],"tradeoffs":["取舍说明"],"acceptance":["整体验收方式"],"risks":["风险"]}
要求：步骤 3-8 步、按执行顺序、每步可独立验收；需求单中标注为默认值假设的决策要在 risks 里提示。`

func (s *InterviewService) modelMakePlan(ctx context.Context, sheet *interview.RequirementSheet, feedback string) (*interview.Plan, error) {
	user := sheet.Markdown()
	if strings.TrimSpace(feedback) != "" {
		user += "\n用户对上一版计划的反馈（请据此调整）：" + strings.TrimSpace(feedback)
	}
	out, err := s.completer.Complete(ctx, planSystemPrompt, user)
	if err != nil {
		return nil, err
	}
	raw := extractJSON(out)
	if raw == "" {
		return nil, errors.New("模型输出中没有 JSON")
	}
	var plan interview.Plan
	if err := json.Unmarshal([]byte(raw), &plan); err != nil {
		return nil, err
	}
	if strings.TrimSpace(plan.Goal) == "" {
		plan.Goal = sheet.Goal
	}
	steps := plan.Steps[:0]
	for _, st := range plan.Steps {
		if strings.TrimSpace(st.Title) != "" {
			steps = append(steps, st)
		}
	}
	plan.Steps = steps
	if len(plan.Steps) == 0 {
		return nil, errors.New("模型计划没有有效步骤")
	}
	return &plan, nil
}

// fallbackDecisionPoints 无模型/模型失败时的通用决策点，保证流程可走通。
func fallbackDecisionPoints(goal string) []interview.DecisionPoint {
	return []interview.DecisionPoint{
		{
			ID:         "scope",
			Question:   fmt.Sprintf("「%s」这次想做到什么范围？", goal),
			Why:        "范围决定工作量和交付形态，先定边界避免做过头或不够用",
			Importance: 40,
			Options: []interview.Option{
				{ID: "mvp", Label: "先做最小可用版", Explanation: "只做核心功能，尽快看到能用的结果，细节后续再补"},
				{ID: "full", Label: "一次做完整", Explanation: "把想到的功能都做齐，周期更长但不用返工补齐"},
				{ID: "prototype", Label: "先出方案/原型确认", Explanation: "先产出方案或演示稿，你看过认可后再正式动手"},
			},
			Terms:   map[string]string{"最小可用版": "只包含最核心功能、能实际使用的第一版"},
			Default: "mvp",
		},
		{
			ID:         "audience",
			Question:   "这个成果主要是给谁用/看？",
			Why:        "使用对象决定表达方式、专业程度和细节取舍",
			Importance: 30,
			Options: []interview.Option{
				{ID: "self", Label: "我自己用", Explanation: "按你的习惯来，不用考虑易懂性和通用性"},
				{ID: "team", Label: "团队/同事", Explanation: "需要考虑协作规范、可读性和交接"},
				{ID: "public", Label: "对外公开", Explanation: "需要考虑完整性、观感和不同背景读者的理解"},
			},
			Default: "self",
		},
		{
			ID:         "constraints",
			Question:   "有没有必须遵守的约束？（时间、预算、已有工具/格式等）",
			Why:        "约束会直接排除一部分做法，提前知道能少走弯路",
			Importance: 20,
			Options: []interview.Option{
				{ID: "none", Label: "没有硬约束", Explanation: "按效果最优的方式来，你不满意再调整"},
				{ID: "fast", Label: "越快越好", Explanation: "优先速度，接受细节粗糙"},
				{ID: "existing", Label: "要贴合现有工具/格式", Explanation: "沿用你已有的工具链、文件格式或风格规范"},
			},
			Default: "none",
		},
		{
			ID:         "acceptance",
			Question:   "做到什么程度你会觉得「可以了」？",
			Why:        "验收标准决定什么时候停、以及要验证到多细",
			Importance: 10,
			Options: []interview.Option{
				{ID: "works", Label: "能用就行", Explanation: "核心路径跑通即可，边角情况不深究"},
				{ID: "verified", Label: "验证过才算完", Explanation: "逐项核对需求并实际验证后才交付"},
				{ID: "polished", Label: "要打磨到可直接交付", Explanation: "细节、观感、文档都做到能直接拿去用/发"},
			},
			Default: "verified",
		},
	}
}

// ---------------------------------------------------------------------------
// 响应形态与状态驱动
// ---------------------------------------------------------------------------

type InterviewOption struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
	Explanation string `json:"explanation,omitempty"`
}

type InterviewQuestion struct {
	DecisionID string            `json:"decision_id"`
	Question   string            `json:"question"`
	Why        string            `json:"why,omitempty"`
	Options    []InterviewOption `json:"options,omitempty"`
	Terms      map[string]string `json:"terms,omitempty"`
	Remaining  int               `json:"remaining"`
	Default    string            `json:"default,omitempty"`
}

type InterviewResponse struct {
	InterviewID     string                      `json:"interview_id"`
	Stage           string                      `json:"stage"`
	Question        *InterviewQuestion          `json:"question,omitempty"`
	Sheet           *interview.RequirementSheet `json:"sheet,omitempty"`
	Plan            *interview.Plan             `json:"plan,omitempty"`
	Degraded        bool                        `json:"degraded,omitempty"`
	ExecutionPrompt string                      `json:"execution_prompt,omitempty"`
	SessionID       string                      `json:"session_id,omitempty"`
}

// viewLocked 组装响应：questioning 附当前问题（问完/达上限时 Next 自动
// 生成计划转 confirming），confirming/ready 附 sheet+plan。须持有 entry.mu。
func (s *InterviewService) viewLocked(ctx context.Context, entry *interviewEntry) (InterviewResponse, error) {
	sess := entry.session
	resp := InterviewResponse{
		InterviewID: sess.ID,
		Stage:       string(sess.Stage),
		Degraded:    entry.degraded,
		SessionID:   entry.sessionID,
	}
	if sess.Stage == interview.StageQuestioning {
		q, err := sess.Next(ctx)
		if err != nil {
			return resp, err
		}
		resp.Stage = string(sess.Stage)
		resp.Degraded = entry.degraded
		if q != nil {
			remaining := q.Total - q.Index + 1
			if remaining < 1 {
				remaining = 1
			}
			question := &InterviewQuestion{
				DecisionID: q.Decision.ID,
				Question:   q.Decision.Question,
				Why:        q.Decision.Why,
				Terms:      q.Decision.Terms,
				Remaining:  remaining,
				Default:    q.Decision.Default,
			}
			for _, o := range q.Decision.Options {
				question.Options = append(question.Options, InterviewOption{
					ID:          o.ID,
					Label:       o.Label,
					Description: o.Explanation,
					Explanation: o.Explanation,
				})
			}
			resp.Question = question
			return resp, nil
		}
	}
	resp.Sheet = sess.Sheet
	resp.Plan = sess.Plan
	return resp, nil
}

func (s *InterviewService) Start(ctx context.Context, goal, sessionID string) (InterviewResponse, error) {
	goal = strings.TrimSpace(goal)
	if goal == "" {
		return InterviewResponse{}, fmt.Errorf("%w: goal 不能为空", ErrInterviewInvalid)
	}
	s.mu.Lock()
	s.ensureLoadedLocked()
	s.seq++
	id := fmt.Sprintf("iv_%d_%d", time.Now().UnixNano(), s.seq)
	s.mu.Unlock()

	entry := &interviewEntry{sessionID: strings.TrimSpace(sessionID)}
	entry.session = interview.NewSession(id, goal, nil, s.config(entry))

	entry.mu.Lock()
	err := entry.session.Start(ctx)
	var resp InterviewResponse
	if err == nil {
		resp, err = s.viewLocked(ctx, entry)
	}
	entry.mu.Unlock()
	if err != nil {
		return InterviewResponse{}, err
	}
	s.mu.Lock()
	s.entries[id] = entry
	s.mu.Unlock()
	s.persist()
	return resp, nil
}

func (s *InterviewService) Answer(ctx context.Context, id, value string) (InterviewResponse, error) {
	if strings.TrimSpace(value) == "" {
		return InterviewResponse{}, fmt.Errorf("%w: value 不能为空", ErrInterviewInvalid)
	}
	entry := s.get(id)
	if entry == nil {
		return InterviewResponse{}, ErrInterviewNotFound
	}
	entry.mu.Lock()
	if entry.session.Stage != interview.StageQuestioning {
		stage := string(entry.session.Stage)
		entry.mu.Unlock()
		return InterviewResponse{}, &ConflictError{Stage: stage}
	}
	err := entry.session.Answer(strings.TrimSpace(value))
	var resp InterviewResponse
	if err == nil {
		resp, err = s.viewLocked(ctx, entry)
	}
	entry.mu.Unlock()
	if err != nil {
		return InterviewResponse{}, err
	}
	s.persist()
	return resp, nil
}

// JustDoIt 逃生口：剩余问题用默认值填充直接出计划；已在 confirming/ready
// 时幂等返回当前视图。
func (s *InterviewService) JustDoIt(ctx context.Context, id string) (InterviewResponse, error) {
	entry := s.get(id)
	if entry == nil {
		return InterviewResponse{}, ErrInterviewNotFound
	}
	entry.mu.Lock()
	var err error
	if entry.session.Stage == interview.StageQuestioning {
		err = entry.session.JustDoIt(ctx)
	}
	var resp InterviewResponse
	if err == nil {
		resp, err = s.viewLocked(ctx, entry)
	}
	entry.mu.Unlock()
	if err != nil {
		return InterviewResponse{}, err
	}
	s.persist()
	return resp, nil
}

func (s *InterviewService) ConfirmPlan(ctx context.Context, id string, approved bool, feedback string) (InterviewResponse, error) {
	entry := s.get(id)
	if entry == nil {
		return InterviewResponse{}, ErrInterviewNotFound
	}
	entry.mu.Lock()
	if entry.session.Stage != interview.StageConfirming {
		stage := string(entry.session.Stage)
		entry.mu.Unlock()
		return InterviewResponse{}, &ConflictError{Stage: stage}
	}
	var err error
	if approved {
		err = entry.session.ConfirmPlan()
	} else {
		err = entry.session.RejectPlan(ctx, strings.TrimSpace(feedback), true)
	}
	var resp InterviewResponse
	if err == nil {
		resp, err = s.viewLocked(ctx, entry)
	}
	if err == nil && approved {
		resp.ExecutionPrompt = buildExecutionPrompt(entry.session)
	}
	entry.mu.Unlock()
	if err != nil {
		return InterviewResponse{}, err
	}
	s.persist()
	return resp, nil
}

func buildExecutionPrompt(sess *interview.Session) string {
	var b strings.Builder
	fmt.Fprintf(&b, "请按以下已确认的需求单与实施计划执行，不要再追问澄清问题；遇到默认值假设项时按计划中的取舍处理并在结果中说明。\n\n目标：%s\n", sess.Goal)
	if sess.Sheet != nil {
		b.WriteString("\n")
		b.WriteString(sess.Sheet.Markdown())
	}
	if sess.Plan != nil {
		b.WriteString("\n")
		b.WriteString(sess.Plan.Markdown())
	}
	return b.String()
}
