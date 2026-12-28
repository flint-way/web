import { handlePersist, loadInitialPayload } from './storage';
import type { Attachment, MetaResponse } from './types';

export type WasmLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface WasmStatusSnapshot {
  status: WasmLoadStatus;
  error: string | null;
}

interface GoInstance {
  importObject: WebAssembly.Imports;
  run(instance: WebAssembly.Instance): Promise<void>;
}

interface FlintwayWasmGlobal {
  init(
    initPayloadJSON: string,
    onPersist: (kind: string, key: string, valueJSON: string) => void
  ): Promise<string>;
  call(method: string, payloadJSON: string): Promise<string>;
  startChatStream(
    requestJSON: string,
    onEvent: (eventName: string, dataJSON: string) => void
  ): Promise<string>;
  /** proactive 投递订阅：cb("proactive_message", json)；运行时未 init 时返回 false。无退订。 */
  subscribeProactive?(cb: (eventName: string, dataJSON: string) => void): boolean;
}

export type ProactiveEventCallback = (eventName: string, dataJSON: string) => void;

declare global {
  // eslint-disable-next-line no-var
  var Go: (new () => GoInstance) | undefined;
  // eslint-disable-next-line no-var
  var __flintwayWasm: FlintwayWasmGlobal | undefined;
}

interface RpcEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface ChatStreamRequest {
  session_id?: string;
  message: string;
  attachments?: Attachment[];
  use_knowledge?: boolean;
}

export interface ChatStreamResult {
  ok: boolean;
  aborted?: boolean;
  error?: string;
}

function getBaseUrl(): string {
  const raw = import.meta.env.BASE_URL || '/';
  return raw.endsWith('/') ? raw : `${raw}/`;
}

let scriptLoadPromise: Promise<void> | null = null;

function ensureWasmExecLoaded(): Promise<void> {
  if (typeof globalThis.Go === 'function') {
    return Promise.resolve();
  }
  if (scriptLoadPromise) {
    return scriptLoadPromise;
  }

  scriptLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-flintway-wasm-exec="true"]');
    if (existing) {
      if (typeof globalThis.Go === 'function') {
        resolve();
        return;
      }
      const onLoad = () => {
        cleanup();
        if (typeof globalThis.Go === 'function') resolve();
        else reject(new Error('wasm_exec.js 已加载但未导出 Go 运行时'));
      };
      const onError = () => {
        cleanup();
        scriptLoadPromise = null;
        reject(new Error('加载 wasm_exec.js 失败'));
      };
      const cleanup = () => {
        existing.removeEventListener('load', onLoad);
        existing.removeEventListener('error', onError);
      };
      existing.addEventListener('load', onLoad);
      existing.addEventListener('error', onError);
      return;
    }

    const script = document.createElement('script');
    script.src = `${getBaseUrl()}wasm_exec.js`;
    script.async = true;
    script.dataset.flintwayWasmExec = 'true';
    script.onload = () => {
      if (typeof globalThis.Go === 'function') {
        resolve();
      } else {
        scriptLoadPromise = null;
        reject(new Error('wasm_exec.js 已加载但未导出 Go 运行时'));
      }
    };
    script.onerror = () => {
      script.remove();
      scriptLoadPromise = null;
      reject(new Error('加载 wasm_exec.js 失败，请检查静态资源部署'));
    };
    document.head.appendChild(script);
  });

  return scriptLoadPromise;
}

async function instantiateWasm(go: GoInstance): Promise<WebAssembly.WebAssemblyInstantiatedSource> {
  const wasmUrl = `${getBaseUrl()}flintway.wasm`;
  if (typeof WebAssembly.instantiateStreaming === 'function') {
    try {
      return await WebAssembly.instantiateStreaming(fetch(wasmUrl), go.importObject);
    } catch {
      // Static hosts without application/wasm MIME type fall back to ArrayBuffer instantiation.
    }
  }
  const resp = await fetch(wasmUrl);
  if (!resp.ok) {
    throw new Error(`加载 flintway.wasm 失败 (HTTP ${resp.status})`);
  }
  const buf = await resp.arrayBuffer();
  return WebAssembly.instantiate(buf, go.importObject);
}

async function waitForWasmGlobal(earlyExitPromise: Promise<never>): Promise<FlintwayWasmGlobal> {
  if (globalThis.__flintwayWasm) {
    return globalThis.__flintwayWasm;
  }
  const deadline = Date.now() + 15_000;
  return Promise.race([
    earlyExitPromise,
    (async () => {
      while (!globalThis.__flintwayWasm) {
        if (Date.now() > deadline) {
          throw new Error('等待 Wasm 运行时注册超时');
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      return globalThis.__flintwayWasm;
    })(),
  ]);
}

class WasmBridgeClient {
  private initPromise: Promise<MetaResponse> | null = null;
  private cachedMeta: MetaResponse | null = null;
  private snapshot: WasmStatusSnapshot = { status: 'idle', error: null };
  private listeners = new Set<(snap: WasmStatusSnapshot) => void>();
  private proactiveListeners = new Set<ProactiveEventCallback>();

  private setStatus(status: WasmLoadStatus, error: string | null = null) {
    this.snapshot = { status, error };
    for (const fn of this.listeners) {
      fn(this.snapshot);
    }
  }

  getStatus(): WasmStatusSnapshot {
    return this.snapshot;
  }

  subscribeStatus(fn: (snap: WasmStatusSnapshot) => void): () => void {
    this.listeners.add(fn);
    fn(this.snapshot);
    return () => {
      this.listeners.delete(fn);
    };
  }

  ready(): Promise<MetaResponse> {
    if (this.cachedMeta && this.snapshot.status === 'ready') {
      return Promise.resolve(this.cachedMeta);
    }
    if (!this.initPromise) {
      this.initPromise = this.bootstrap().catch((err) => {
        this.initPromise = null;
        this.cachedMeta = null;
        const msg = err instanceof Error ? err.message : String(err);
        this.setStatus('error', msg || 'Wasm 初始化失败');
        throw err;
      });
    }
    return this.initPromise;
  }

  retry(): Promise<MetaResponse> {
    this.initPromise = null;
    this.cachedMeta = null;
    return this.ready();
  }

  private async bootstrap(): Promise<MetaResponse> {
    this.setStatus('loading', null);

    let wasm = globalThis.__flintwayWasm;
    if (!wasm) {
      await ensureWasmExecLoaded();
      const GoCtor = globalThis.Go;
      if (!GoCtor) {
        throw new Error('Go WebAssembly 运行时不可用');
      }
      const go = new GoCtor();
      const { instance } = await instantiateWasm(go);

      // Do NOT await go.run(instance) because Go's `select {}` keeps it alive forever.
      const earlyExitPromise = new Promise<never>((_, reject) => {
        Promise.resolve(go.run(instance)).then(
          () => {
            if (!globalThis.__flintwayWasm) {
              reject(new Error('Wasm 主程序意外提前退出'));
            }
          },
          (err) => {
            if (!globalThis.__flintwayWasm) {
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          }
        );
      });

      wasm = await waitForWasmGlobal(earlyExitPromise);
    }

    const payload = await loadInitialPayload();
    const metaJSON = await wasm.init(JSON.stringify(payload), (kind, key, valueJSON) => {
      void handlePersist(kind, key, valueJSON);
    });
    // 每次 init（含 retry 重建 bridge）后挂一次全局投递回调，分发给当前订阅者；
    // 旧 bridge 的订阅随其 shutdown 失效，不会重复投递。
    wasm.subscribeProactive?.((eventName, dataJSON) => {
      for (const fn of this.proactiveListeners) {
        fn(eventName, dataJSON);
      }
    });
    const meta = JSON.parse(metaJSON) as MetaResponse;
    this.cachedMeta = meta;
    this.setStatus('ready', null);
    return meta;
  }

  async call<T = Record<string, unknown>>(method: string, payload?: unknown): Promise<T> {
    await this.ready();
    const wasm = globalThis.__flintwayWasm;
    if (!wasm) {
      throw new Error('Wasm 运行时未就绪');
    }
    const payloadJSON = payload === undefined ? '' : JSON.stringify(payload);
    const raw = await wasm.call(method, payloadJSON);
    const parsed = JSON.parse(raw) as RpcEnvelope<T>;
    if (!parsed.ok) {
      throw new Error(parsed.error || `RPC ${method} 调用失败`);
    }
    return parsed.data as T;
  }

  async startChatStream(
    req: ChatStreamRequest,
    onEvent: (eventName: string, dataJSON: string) => void
  ): Promise<ChatStreamResult> {
    await this.ready();
    const wasm = globalThis.__flintwayWasm;
    if (!wasm) {
      throw new Error('Wasm 运行时未就绪');
    }
    const raw = await wasm.startChatStream(JSON.stringify(req), onEvent);
    return JSON.parse(raw) as ChatStreamResult;
  }

  /**
   * 订阅 proactive 实时投递（wasm 形态）。init 前订阅亦可，init 完成后自动生效；
   * wasm 加载失败时永不触发，调用方应结合 subscribeStatus 走 server SSE 回退。
   */
  subscribeProactive(cb: ProactiveEventCallback): () => void {
    this.proactiveListeners.add(cb);
    return () => {
      this.proactiveListeners.delete(cb);
    };
  }
}

export const wasmBridge = new WasmBridgeClient();
