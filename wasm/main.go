//go:build js && wasm

package main

import (
	"context"
	"encoding/json"
	"syscall/js"
)

func newPromise(fn func(resolve, reject js.Value)) js.Value {
	handler := js.FuncOf(func(_ js.Value, args []js.Value) any {
		resolve := args[0]
		reject := args[1]
		go fn(resolve, reject)
		return nil
	})
	promiseCtor := js.Global().Get("Promise")
	p := promiseCtor.New(handler)
	handler.Release()
	return p
}

func makeJSError(msg string) js.Value {
	return js.Global().Get("Error").New(msg)
}

func marshalResult(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		errJSON, _ := json.Marshal(map[string]any{"ok": false, "error": err.Error()})
		return string(errJSON)
	}
	return string(b)
}

func main() {
	apiObj := js.Global().Get("Object").New()

	apiObj.Set("init", js.FuncOf(func(_ js.Value, args []js.Value) any {
		var initPayloadJSON string
		if len(args) > 0 && args[0].Type() == js.TypeString {
			initPayloadJSON = args[0].String()
		}
		var onPersistCB js.Value
		if len(args) > 1 && args[1].Type() == js.TypeFunction {
			onPersistCB = args[1]
		}
		return newPromise(func(resolve, reject js.Value) {
			var onPersist func(kind, key, valueJSON string)
			if !onPersistCB.IsUndefined() && !onPersistCB.IsNull() && onPersistCB.Type() == js.TypeFunction {
				onPersist = func(kind, key, valueJSON string) {
					onPersistCB.Invoke(kind, key, valueJSON)
				}
			}
			meta, err := initBridge(context.Background(), initPayloadJSON, onPersist)
			if err != nil {
				reject.Invoke(makeJSError(err.Error()))
				return
			}
			resolve.Invoke(marshalResult(meta))
		})
	}))

	apiObj.Set("call", js.FuncOf(func(_ js.Value, args []js.Value) any {
		var method, payloadJSON string
		if len(args) > 0 && args[0].Type() == js.TypeString {
			method = args[0].String()
		}
		if len(args) > 1 && args[1].Type() == js.TypeString {
			payloadJSON = args[1].String()
		}
		return newPromise(func(resolve, _ js.Value) {
			rt := getBridge()
			if rt == nil {
				resolve.Invoke(marshalResult(map[string]any{"ok": false, "error": "Wasm 运行时尚未初始化"}))
				return
			}
			data, err := rt.handleCall(context.Background(), method, payloadJSON)
			if err != nil {
				resolve.Invoke(marshalResult(map[string]any{"ok": false, "error": err.Error()}))
				return
			}
			resolve.Invoke(marshalResult(map[string]any{"ok": true, "data": data}))
		})
	}))

	apiObj.Set("startChatStream", js.FuncOf(func(_ js.Value, args []js.Value) any {
		var requestJSON string
		if len(args) > 0 && args[0].Type() == js.TypeString {
			requestJSON = args[0].String()
		}
		var onEventCB js.Value
		if len(args) > 1 && args[1].Type() == js.TypeFunction {
			onEventCB = args[1]
		}
		return newPromise(func(resolve, _ js.Value) {
			rt := getBridge()
			if rt == nil {
				resolve.Invoke(marshalResult(map[string]any{"ok": false, "error": "Wasm 运行时尚未初始化"}))
				return
			}
			onEvent := func(eventName, dataJSON string) {
				if !onEventCB.IsUndefined() && !onEventCB.IsNull() && onEventCB.Type() == js.TypeFunction {
					onEventCB.Invoke(eventName, dataJSON)
				}
			}
			res := rt.startChatStream(requestJSON, onEvent)
			resolve.Invoke(marshalResult(res))
		})
	}))

	// proactive 投递订阅：cb("proactive_message", jsonString)。
	// 页面开着才有投递；补投用 call("proactive.messages", {since})。
	apiObj.Set("subscribeProactive", js.FuncOf(func(_ js.Value, args []js.Value) any {
		if len(args) == 0 || args[0].Type() != js.TypeFunction {
			return false
		}
		cb := args[0]
		rt := getBridge()
		if rt == nil {
			return false
		}
		rt.addProactiveSubscriber(func(eventName, dataJSON string) {
			cb.Invoke(eventName, dataJSON)
		})
		return true
	}))

	js.Global().Set("__flintwayWasm", apiObj)
	select {}
}
