package server

// interview HTTP 适配层：逻辑在 internal/interaction 共享层（wasm 形态
// 共用同一实现），这里只做 JSON 编解码与错误映射，存储走配置目录文件。
//
//	POST /api/interview/start        {goal, session_id?}
//	POST /api/interview/answer       {interview_id, value}
//	POST /api/interview/just-do-it   {interview_id}
//	POST /api/interview/confirm-plan {interview_id, approved, feedback?}

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"

	"github.com/flint-way/web/internal/interaction"
)

// interviewFileStore 把访谈快照持久化到用户配置目录 flintway/interviews.json。
type interviewFileStore struct{ path func() string }

func (s interviewFileStore) Load() ([]byte, error) {
	p := s.path()
	if p == "" {
		return nil, nil
	}
	raw, err := os.ReadFile(p)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	return raw, err
}

func (s interviewFileStore) Save(data []byte) error {
	p := s.path()
	if p == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

func (s *Server) interviewFilePath() string {
	if s.interviewFile != "" {
		return s.interviewFile
	}
	dir, err := os.UserConfigDir()
	if err != nil || dir == "" {
		return ""
	}
	return filepath.Join(dir, "flintway", "interviews.json")
}

func (s *Server) interviewService() *interaction.InterviewService {
	s.interactionMu.Lock()
	defer s.interactionMu.Unlock()
	if s.interviewSvc == nil {
		s.interviewSvc = interaction.NewInterviewService(
			interaction.AgentCompleter{Agent: s.agent},
			interviewFileStore{path: s.interviewFilePath},
		)
	}
	return s.interviewSvc
}

func writeInterviewResult(w http.ResponseWriter, resp interaction.InterviewResponse, err error) {
	if err != nil {
		var conflict *interaction.ConflictError
		switch {
		case errors.Is(err, interaction.ErrInterviewInvalid):
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		case errors.Is(err, interaction.ErrInterviewNotFound):
			writeJSON(w, http.StatusNotFound, map[string]interface{}{"error": err.Error()})
		case errors.As(err, &conflict):
			writeJSON(w, http.StatusConflict, map[string]interface{}{
				"error": "当前阶段不能执行该操作", "stage": conflict.Stage,
			})
		default:
			writeInternalError(w, "interview 处理失败", err)
		}
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleInterviewStart(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Goal      string `json:"goal"`
		SessionID string `json:"session_id,omitempty"`
	}
	if err := readJSONBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	resp, err := s.interviewService().Start(r.Context(), req.Goal, req.SessionID)
	writeInterviewResult(w, resp, err)
}

func (s *Server) handleInterviewAnswer(w http.ResponseWriter, r *http.Request) {
	var req struct {
		InterviewID string `json:"interview_id"`
		Value       string `json:"value"`
	}
	if err := readJSONBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	resp, err := s.interviewService().Answer(r.Context(), req.InterviewID, req.Value)
	writeInterviewResult(w, resp, err)
}

func (s *Server) handleInterviewJustDoIt(w http.ResponseWriter, r *http.Request) {
	var req struct {
		InterviewID string `json:"interview_id"`
	}
	if err := readJSONBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	resp, err := s.interviewService().JustDoIt(r.Context(), req.InterviewID)
	writeInterviewResult(w, resp, err)
}

func (s *Server) handleInterviewConfirmPlan(w http.ResponseWriter, r *http.Request) {
	var req struct {
		InterviewID string `json:"interview_id"`
		Approved    bool   `json:"approved"`
		Feedback    string `json:"feedback,omitempty"`
	}
	if err := readJSONBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	resp, err := s.interviewService().ConfirmPlan(r.Context(), req.InterviewID, req.Approved, req.Feedback)
	writeInterviewResult(w, resp, err)
}
