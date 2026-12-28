import type { WebRuntimeSettings } from './types';

export const DB_NAME = 'flintway_web_v1';
export const DB_VERSION = 1;

export type StoreName = 'sessions' | 'knowledge' | 'models' | 'config';

export interface StoredSession {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  messages: unknown[];
  summary?: string;
}

export interface StoredKnowledgeDoc {
  id: string;
  name: string;
  mime: string;
  size_bytes: number;
  chars: number;
  chunks: number;
  created_at: string;
  text?: string;
}

export interface StoredModelStoreData {
  current?: string;
  models?: string[];
  endpoints?: Array<{
    model: string;
    base_url?: string;
    api_key?: string;
    has_api_key?: boolean;
    custom?: boolean;
  }>;
  groups?: Array<{
    id: string;
    name: string;
    base_url: string;
    api_key?: string;
    has_api_key?: boolean;
    models: string[];
  }>;
}

/** proactive 补投消息（后端 ProactiveMessage，at 为 unix 秒），前端只做不透明回注。 */
export interface StoredProactiveMessage {
  id: string;
  title: string;
  body: string;
  at: number;
}

/** proactive 配置（后端 ProactiveConfig），前端只做不透明回注。 */
export interface StoredProactiveConfig {
  quiet_start: number;
  quiet_end: number;
  min_interval_sec: number;
  interval_sec: number;
  enabled: boolean;
}

export interface InitialHydrationPayload {
  sessions: StoredSession[];
  archivedIds: string[];
  knowledgeDocs: StoredKnowledgeDoc[];
  modelStore?: StoredModelStoreData;
  systemPrompt?: string;
  settings?: WebRuntimeSettings;
  // 交互兼容水合（与 wasm initPayload 字段一一对应，缺省则后端内存存储）
  interviews?: unknown;
  proactiveMessages?: StoredProactiveMessage[];
  proactiveConfig?: StoredProactiveConfig;
}

interface StorageBackend {
  get<T>(store: StoreName, key: string): Promise<T | undefined>;
  getAll<T>(store: StoreName): Promise<T[]>;
  put(store: StoreName, value: unknown, key?: string): Promise<void>;
  del(store: StoreName, key: string): Promise<void>;
}

function createMemoryBackend(): StorageBackend {
  const stores: Record<StoreName, Map<string, unknown>> = {
    sessions: new Map(),
    knowledge: new Map(),
    models: new Map(),
    config: new Map(),
  };

  return {
    async get<T>(store: StoreName, key: string): Promise<T | undefined> {
      return stores[store].get(key) as T | undefined;
    },
    async getAll<T>(store: StoreName): Promise<T[]> {
      return Array.from(stores[store].values()) as T[];
    },
    async put(store: StoreName, value: unknown, key?: string): Promise<void> {
      if (store === 'sessions') {
        const obj = value as { id?: string } | null;
        const id = key || obj?.id;
        if (id) stores.sessions.set(id, value);
        return;
      }
      if (key) stores[store].set(key, value);
    },
    async del(store: StoreName, key: string): Promise<void> {
      stores[store].delete(key);
    },
  };
}

function openIndexedDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('sessions')) {
        db.createObjectStore('sessions', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('knowledge')) {
        db.createObjectStore('knowledge');
      }
      if (!db.objectStoreNames.contains('models')) {
        db.createObjectStore('models');
      }
      if (!db.objectStoreNames.contains('config')) {
        db.createObjectStore('config');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
    req.onblocked = () => reject(new Error('IndexedDB open blocked'));
  });
}

function createIDBBackend(db: IDBDatabase): StorageBackend {
  const runTx = <T>(
    store: StoreName,
    mode: IDBTransactionMode,
    exec: (os: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> =>
    new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const os = tx.objectStore(store);
      const req = exec(os);
      let result: T;
      req.onsuccess = () => {
        result = req.result;
      };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || req.error || new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });

  return {
    get<T>(store: StoreName, key: string): Promise<T | undefined> {
      return runTx<T | undefined>(store, 'readonly', (os) => os.get(key));
    },
    getAll<T>(store: StoreName): Promise<T[]> {
      return runTx<T[]>(store, 'readonly', (os) => os.getAll());
    },
    async put(store: StoreName, value: unknown, key?: string): Promise<void> {
      await runTx(store, 'readwrite', (os) =>
        store === 'sessions' ? os.put(value) : os.put(value, key)
      );
    },
    async del(store: StoreName, key: string): Promise<void> {
      await runTx(store, 'readwrite', (os) => os.delete(key));
    },
  };
}

let backendPromise: Promise<StorageBackend> | null = null;
const memoryFallback = createMemoryBackend();

async function getBackend(): Promise<StorageBackend> {
  if (!backendPromise) {
    backendPromise = openIndexedDB()
      .then((db) => {
        db.onversionchange = () => {
          db.close();
          backendPromise = null;
        };
        return createIDBBackend(db);
      })
      .catch(() => memoryFallback);
  }
  return backendPromise;
}

// 串行写队列，确保快速连续的 onPersist 事件按顺序落盘，不出现竞态覆盖。
let persistQueue: Promise<void> = Promise.resolve();

function parseValueJSON<T>(raw: string): T | undefined {
  if (!raw || !raw.trim()) return undefined;
  return JSON.parse(raw) as T;
}

export function handlePersist(kind: string, key: string, valueJSON: string): Promise<void> {
  const task = persistQueue.then(async () => {
    const backend = await getBackend();
    switch (kind) {
      case 'session_upsert': {
        const session = parseValueJSON<StoredSession>(valueJSON);
        if (session && session.id) {
          await backend.put('sessions', session);
        }
        break;
      }
      case 'session_delete': {
        if (key) {
          await backend.del('sessions', key);
        }
        break;
      }
      case 'sessions_meta': {
        const ids = parseValueJSON<string[]>(valueJSON) ?? [];
        const configKey = key === 'archived' || !key ? 'archived' : key;
        await backend.put('config', ids, configKey);
        break;
      }
      case 'models': {
        const storeData = parseValueJSON<StoredModelStoreData>(valueJSON);
        if (storeData) {
          await backend.put('models', storeData, key || 'store');
        }
        break;
      }
      case 'knowledge': {
        const docs = parseValueJSON<StoredKnowledgeDoc[]>(valueJSON) ?? [];
        await backend.put('knowledge', docs, key || 'docs');
        break;
      }
      case 'prompt': {
        const promptVal = parseValueJSON<string>(valueJSON);
        if (typeof promptVal === 'string') {
          await backend.put('config', promptVal, 'prompt');
        }
        break;
      }
      case 'settings': {
        const settingsVal = parseValueJSON<WebRuntimeSettings>(valueJSON);
        if (settingsVal) {
          await backend.put('config', settingsVal, 'settings');
        }
        break;
      }
      // 交互兼容：复用 config store（key 即 kind），无需升 DB 版本。
      // 内容为后端快照，前端不解析结构、只原样存取回注。
      case 'interviews': {
        const interviewsVal = parseValueJSON<unknown>(valueJSON);
        if (interviewsVal !== undefined) {
          await backend.put('config', interviewsVal, 'interviews');
        }
        break;
      }
      case 'proactive_messages': {
        const messagesVal = parseValueJSON<StoredProactiveMessage[]>(valueJSON);
        if (Array.isArray(messagesVal)) {
          await backend.put('config', messagesVal, 'proactive_messages');
        }
        break;
      }
      case 'proactive_config': {
        const configVal = parseValueJSON<StoredProactiveConfig>(valueJSON);
        if (configVal) {
          await backend.put('config', configVal, 'proactive_config');
        }
        break;
      }
      default:
        break;
    }
  });

  // 保持队列继续推进，避免单次写入失败阻塞后续持久化。
  persistQueue = task.catch((err) => {
    console.warn('[storage] persist event failed:', kind, key, err);
  });
  return task;
}

export function flushPersistQueue(): Promise<void> {
  return persistQueue;
}

export async function loadInitialPayload(): Promise<InitialHydrationPayload> {
  await flushPersistQueue();
  const backend = await getBackend();
  const [
    sessions,
    archivedIds,
    knowledgeDocs,
    modelStore,
    systemPrompt,
    settings,
    interviews,
    proactiveMessages,
    proactiveConfig,
  ] = await Promise.all([
    backend.getAll<StoredSession>('sessions'),
    backend.get<string[]>('config', 'archived'),
    backend.get<StoredKnowledgeDoc[]>('knowledge', 'docs'),
    backend.get<StoredModelStoreData>('models', 'store'),
    backend.get<string>('config', 'prompt'),
    backend.get<WebRuntimeSettings>('config', 'settings'),
    backend.get<unknown>('config', 'interviews'),
    backend.get<StoredProactiveMessage[]>('config', 'proactive_messages'),
    backend.get<StoredProactiveConfig>('config', 'proactive_config'),
  ]);

  const payload: InitialHydrationPayload = {
    sessions: Array.isArray(sessions) ? sessions : [],
    archivedIds: Array.isArray(archivedIds) ? archivedIds : [],
    knowledgeDocs: Array.isArray(knowledgeDocs) ? knowledgeDocs : [],
  };
  if (modelStore) payload.modelStore = modelStore;
  if (typeof systemPrompt === 'string') payload.systemPrompt = systemPrompt;
  if (settings) payload.settings = settings;
  if (interviews !== undefined && interviews !== null) payload.interviews = interviews;
  if (Array.isArray(proactiveMessages)) payload.proactiveMessages = proactiveMessages;
  if (proactiveConfig) payload.proactiveConfig = proactiveConfig;
  return payload;
}
