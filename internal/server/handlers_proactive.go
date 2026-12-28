package server

// proactive HTTP 适配层：逻辑在 internal/interaction 共享层（wasm 形态
// 共用同一实现），投递经 /api/native/events 广播
// event: proactive_message {id,title,body,at}（at 为 unix 秒）。
//
//	GET  /api/proactive/messages?since=<unix秒> -> {messages:[{id,title,body,at}]}
//	POST /api/proactive/trigger {reason, payload?} -> {ok, triggered, enabled}
//	GET/POST /api/proactive/config {quiet_start,quiet_end,min_interval_sec,interval_sec,enabled}

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/flint-way/web/internal/interaction"
)

func (s *Server) proactiveService() *interaction.ProactiveService {
	s.interactionMu.Lock()
	if s.proactiveSvc == nil {
		s.proactiveSvc = interaction.NewProactiveService(
			interaction.AgentCompleter{Agent: s.agent},
			func(msg interaction.ProactiveMessage) {
				payload, err := json.Marshal(msg)
				if err != nil {
					payload = []byte("{}")
				}
				s.EmitNativeRaw(RawNativeEvent{Type: "proactive_message", Payload: payload})
			},
		)
	}
	svc := s.proactiveSvc
	s.interactionMu.Unlock()
	svc.Start()
	return svc
}

func (s *Server) handleProactiveMessages(w http.ResponseWriter, r *http.Request) {
	since := int64(0)
	if raw := strings.TrimSpace(r.URL.Query().Get("since")); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < 0 {
			writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": "since 必须是 unix 秒时间戳"})
			return
		}
		since = v
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"messages": s.proactiveService().Messages(since),
	})
}

func (s *Server) handleProactiveTrigger(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Reason  string `json:"reason"`
		Payload string `json:"payload,omitempty"`
	}
	if err := readJSONBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	svc := s.proactiveService()
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"ok":        true,
		"triggered": svc.Trigger(req.Reason, req.Payload),
		"enabled":   svc.Config().Enabled,
	})
}

func (s *Server) handleProactiveConfigGet(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.proactiveService().Config())
}

func (s *Server) handleProactiveConfigSet(w http.ResponseWriter, r *http.Request) {
	var patch interaction.ProactiveConfigPatch
	if err := readJSONBody(r, &patch); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	cfg, err := s.proactiveService().SetConfig(patch)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]interface{}{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, cfg)
}
