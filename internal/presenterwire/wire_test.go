package presenterwire

import (
	"testing"

	agent2 "github.com/flint-way/core/agent"
)

// 桥接冒烟：入队/清理经桥归约成 PresenterUpdate 发出，
// 队列项按 ID 对账（排队气泡的数据源）。
func TestAttachForwardsQueueProjection(t *testing.T) {
	ag := agent2.NewAgent()
	var updates []agent2.PresenterUpdate
	unsub := Attach(ag, func(name string, payload any) {
		if name != "presenter" {
			t.Errorf("event=%q want presenter", name)
		}
		if upd, ok := payload.(agent2.PresenterUpdate); ok {
			updates = append(updates, upd)
		}
	})
	defer unsub()

	item, _ := ag.Enqueue(agent2.EnqueueRequest{Message: "插话", Mode: agent2.InputModeSteer})
	if item.ID == "" {
		t.Fatal("enqueue 应返回 ID")
	}
	ag.ClearQueuedInputs()

	var sawQueued, sawCleared bool
	for _, upd := range updates {
		if upd.Err != "" {
			t.Fatalf("presenter err: %s", upd.Err)
		}
		for _, p := range upd.Patches {
			if p.Queued != nil && p.Queued.ID == item.ID {
				switch p.Queued.Status {
				case "queued":
					sawQueued = true
					if p.Queued.Ref.Preview != "插话" {
						t.Fatalf("preview=%q", p.Queued.Ref.Preview)
					}
				case "cleared":
					sawCleared = true
				}
			}
		}
	}
	if !sawQueued || !sawCleared {
		t.Fatalf("sawQueued=%v sawCleared=%v updates=%d", sawQueued, sawCleared, len(updates))
	}
	if view, ok := ag.PresenterView(); !ok || len(view.Queue) != 1 {
		t.Fatalf("view ok=%v queue=%+v", ok, view.Queue)
	}
}

func TestAttachNilSafe(t *testing.T) {
	Attach(nil, nil)()
	Attach(agent2.NewAgent(), nil)()
}
