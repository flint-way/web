import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import zlib from 'node:zlib';

if (!globalThis.crypto) {
  globalThis.crypto = webcrypto;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDir = path.resolve(__dirname, '..');
const publicDir = path.resolve(frontendDir, 'public');
const wasmPath = path.join(publicDir, 'flintway.wasm');
const wasmExecPath = path.join(publicDir, 'wasm_exec.js');

assert.ok(fs.existsSync(wasmPath), `Missing ${wasmPath}; run build-wasm.mjs first`);
assert.ok(fs.existsSync(wasmExecPath), `Missing ${wasmExecPath}; run build-wasm.mjs first`);

// Polyfill require for wasm_exec.js inside ESM context (Node v18+)
if (typeof globalThis.require !== 'function') {
  globalThis.require = createRequire(import.meta.url);
}

// Wrap globalThis.fetch to simulate browser CORS failure for a specific test URL
const origFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input?.url || String(input);
  if (url.includes('cors-blocked.example.test')) {
    throw new TypeError('Failed to fetch');
  }
  return origFetch(input, init);
};

// Load Go Wasm runtime
vm.runInThisContext(fs.readFileSync(wasmExecPath, 'utf8'), { filename: wasmExecPath });
assert.equal(typeof globalThis.Go, 'function', 'Go constructor must be exposed by wasm_exec.js');

// Helper: build a real zlib/FlateDecode compressed PDF
function buildCompressedPDF(text) {
  const safeText = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const contentStream = Buffer.from(`BT /F1 12 Tf 72 720 Td (${safeText}) Tj ET`, 'utf8');
  const compressed = zlib.deflateSync(contentStream);
  return Buffer.concat([
    Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`, 'utf8'),
    compressed,
    Buffer.from('\nendstream\nendobj\n%%EOF\n', 'utf8'),
  ]);
}

// Mock OpenAI-compatible HTTP server for /v1/models and /v1/chat/completions
const serverState = {
  chatRequests: [],
  abortedSlowStream: false,
  askRoundBySessionToken: new Map(),
};

const mockServer = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        data: [
          { id: 'mock-gpt-4o', owned_by: 'mock' },
          { id: 'mock-reasoner', owned_by: 'mock' },
        ],
      })
    );
    return;
  }

  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const parsed = JSON.parse(rawBody);
      serverState.chatRequests.push(parsed);

      const allText = JSON.stringify(parsed.messages || []);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });

      const sendSSE = (obj) => {
        res.write(`data: ${JSON.stringify(obj)}\n\n`);
      };

      // Case 1: Slow stream for chat.stop test
      if (allText.includes('SLOW_HANG_TEST')) {
        sendSSE({ choices: [{ index: 0, delta: { content: '开始处理慢任务...' } }] });
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            sendSSE({ choices: [{ index: 0, delta: { content: '不应该看到这段' }, finish_reason: 'stop' }] });
            res.write('data: [DONE]\n\n');
            res.end();
          }
        }, 15000);
        res.on('close', () => {
          clearTimeout(timer);
          serverState.abortedSlowStream = true;
        });
        return;
      }

      // Case 2: Session A asks user question mid-turn, then resumes with tool answer
      if (allText.includes('ASK_USER_SESSION_A')) {
        const hasToolResult = (parsed.messages || []).some(
          (m) => m.role === 'tool' && String(m.content || '').includes('蓝色方案')
        );
        if (!hasToolResult) {
          sendSSE({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_ask_a',
                      type: 'function',
                      function: {
                        name: 'ask_user_question',
                        arguments: JSON.stringify({
                          questions: [{ question: '请选择部署配色', options: ['蓝色方案', '绿色方案'] }],
                        }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          });
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        sendSSE({
          choices: [{ index: 0, delta: { content: 'Session A 已收到选择：蓝色方案' }, finish_reason: 'stop' }],
        });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      // Case 3: Session B concurrent normal response
      if (allText.includes('CONCURRENT_SESSION_B')) {
        setTimeout(() => {
          sendSSE({
            choices: [{ index: 0, delta: { content: 'Session B 并发回复完成' }, finish_reason: 'stop' }],
          });
          res.write('data: [DONE]\n\n');
          res.end();
        }, 40);
        return;
      }

      sendSSE({
        choices: [{ index: 0, delta: { content: '默认 mock 回复' }, finish_reason: 'stop' }],
      });
      res.write('data: [DONE]\n\n');
      res.end();
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'not found' } }));
});

await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
const { port } = mockServer.address();
const mockBaseURL = `http://127.0.0.1:${port}/v1`;

// Instantiate Wasm
const go = new globalThis.Go();
const wasmBytes = fs.readFileSync(wasmPath);
const { instance } = await WebAssembly.instantiate(wasmBytes, go.importObject);
const goRunPromise = go.run(instance);

// Wait briefly for main() to register globalThis.__flintwayWasm
for (let i = 0; i < 50 && !globalThis.__flintwayWasm; i++) {
  await new Promise((r) => setTimeout(r, 20));
}
const wasm = globalThis.__flintwayWasm;
assert.ok(wasm, 'globalThis.__flintwayWasm must be registered');
assert.equal(typeof wasm.init, 'function');
assert.equal(typeof wasm.call, 'function');
assert.equal(typeof wasm.startChatStream, 'function');

const persistEvents = [];
const onPersist = (kind, key, valueJSON) => {
  persistEvents.push({ kind, key, valueJSON });
};

async function rpc(method, payload = {}) {
  const raw = await wasm.call(method, JSON.stringify(payload));
  const res = JSON.parse(raw);
  return res;
}

async function rpcOk(method, payload = {}) {
  const res = await rpc(method, payload);
  assert.equal(res.ok, true, `${method} failed: ${res.error}`);
  return res.data;
}

try {
  // 1. Fresh init with zero sessions -> creates 1 "默认会话"
  const meta1 = JSON.parse(await wasm.init(JSON.stringify({}), onPersist));
  assert.equal(meta1.mode, 'web');
  assert.equal(meta1.permission_mode, 'readonly');
  assert.ok(
    persistEvents.some((e) => e.kind === 'session_upsert' && JSON.parse(e.valueJSON).title === '默认会话'),
    'Fresh init should emit session_upsert for 默认会话'
  );

  // 2. Reload init with hydrated sessions -> zero new placeholder session created, picks most recently updated non-archived
  persistEvents.length = 0;
  const fixedOldTime = '2025-05-01T10:00:00Z';
  const fixedNewTime = '2025-06-01T10:00:00Z';
  const fixedArchivedNewestTime = '2025-07-01T10:00:00Z';
  const hydratedSessions = [
    {
      id: 'sess_old',
      title: '旧会话',
      created_at: fixedOldTime,
      updated_at: fixedOldTime,
      messages: [{ role: 'user', content: 'old' }],
    },
    {
      id: 'sess_placeholder',
      title: '默认会话',
      created_at: fixedNewTime,
      updated_at: fixedNewTime,
      messages: [
        { role: 'user', content: '自动生成标题第一行\n第二行详情' },
        { role: 'assistant', content: 'ok' },
      ],
    },
    {
      id: 'sess_archived_newest',
      title: '已归档最新',
      created_at: fixedArchivedNewestTime,
      updated_at: fixedArchivedNewestTime,
      messages: [{ role: 'user', content: 'archived' }],
    },
  ];

  const meta2 = JSON.parse(
    await wasm.init(
      JSON.stringify({
        sessions: hydratedSessions,
        archivedIds: ['sess_archived_newest'],
      }),
      onPersist
    )
  );
  assert.equal(meta2.mode, 'web');
  assert.equal(persistEvents.length, 0, 'Reload hydration must not emit spurious onPersist events');

  // Verify selected initial session is sess_placeholder (most recent non-archived), and auto-title preserves UpdatedAt
  const sessList1 = await rpcOk('sessions.list');
  assert.equal(sessList1.current, 'sess_placeholder');
  assert.equal(sessList1.sessions.length, 3, 'Should have exactly 3 hydrated sessions (zero empty placeholder created)');
  const autoTitledPersist = persistEvents.find((e) => e.kind === 'session_upsert' && e.key === 'sess_placeholder');
  assert.ok(autoTitledPersist, 'Auto-title in sessions.list should emit session_upsert');
  const autoTitledDoc = JSON.parse(autoTitledPersist.valueJSON);
  assert.equal(autoTitledDoc.title, '自动生成标题第一行');
  assert.equal(Date.parse(autoTitledDoc.updated_at), Date.parse(fixedNewTime), 'Auto-title must preserve UpdatedAt');

  // 3. Session CRUD: rename (preserving UpdatedAt), create, switch, archive, rollback, delete
  persistEvents.length = 0;
  await rpcOk('sessions.rename', { id: 'sess_old', title: '  重命名会话  ' });
  const renamePersist = persistEvents.find((e) => e.kind === 'session_upsert' && e.key === 'sess_old');
  assert.ok(renamePersist, 'sessions.rename must emit session_upsert');
  const renamedDoc = JSON.parse(renamePersist.valueJSON);
  assert.equal(renamedDoc.title, '重命名会话');
  assert.equal(Date.parse(renamedDoc.updated_at), Date.parse(fixedOldTime), 'Rename must preserve UpdatedAt');

  await rpcOk('sessions.switch', { id: 'sess_placeholder' });
  const rb = await rpcOk('sessions.rollback', { turn_index: 0 });
  assert.equal(rb.content, '自动生成标题第一行\n第二行详情');

  const createdSess = await rpcOk('sessions.create', { title: '临时会话' });
  assert.ok(createdSess.id);
  await rpcOk('sessions.archive', { id: createdSess.id, archived: true });
  assert.ok(
    persistEvents.some((e) => e.kind === 'sessions_meta' && e.key === 'archived'),
    'sessions.archive must emit sessions_meta'
  );
  await rpcOk('sessions.delete', { id: createdSess.id });
  assert.ok(
    persistEvents.some((e) => e.kind === 'session_delete' && e.key === createdSess.id),
    'sessions.delete must emit session_delete'
  );

  // 4. Prompt get/set
  persistEvents.length = 0;
  await rpcOk('prompt.set', { prompt: 'Custom Wasm Prompt' });
  const promptData = await rpcOk('prompt.get');
  assert.equal(promptData.prompt, 'Custom Wasm Prompt');
  assert.ok(persistEvents.some((e) => e.kind === 'prompt' && e.key === 'system'));

  // 5. Models config + models.store in-memory + models.fetch + RAGStore.Embedder sync
  persistEvents.length = 0;
  const kbEmpty = await rpcOk('knowledge.list');
  assert.equal(kbEmpty.mode, 'tfidf', 'Without BaseURL configured, knowledge.list mode must be tfidf');

  const fetched = await rpcOk('models.fetch', { base_url: mockBaseURL, api_key: 'sk-mock' });
  assert.deepEqual(fetched.models, ['mock-gpt-4o', 'mock-reasoner']);

  await rpcOk('models.groups.upsert', {
    id: 'grp_mock',
    name: 'MockProvider',
    base_url: mockBaseURL,
    api_key: 'sk-mock',
    models: ['mock-gpt-4o', 'mock-reasoner'],
  });
  await rpcOk('models.add', {
    model: 'mock-standalone',
    base_url: mockBaseURL,
    api_key: 'sk-mock',
  });
  await rpcOk('models.set', { model: 'mock-gpt-4o' });
  const storedModels = await rpcOk('models.store');
  assert.equal(storedModels.persistent, true);
  assert.equal(storedModels.current, 'mock-gpt-4o');
  assert.ok(
    persistEvents.filter((e) => e.kind === 'models' && e.key === 'store').length >= 4,
    'Every mutating model RPC must emit onPersist("models", "store", ...)'
  );

  // RAGStore.Embedder should now be synced (BaseURL non-empty & !rag_force_tfidf) -> mode = embedding
  const kbAfterModel = await rpcOk('knowledge.list');
  assert.equal(kbAfterModel.mode, 'embedding', 'With active BaseURL and rag_force_tfidf=false, mode must be embedding');

  // Force TF-IDF via settings.set
  persistEvents.length = 0;
  await rpcOk('settings.set', {
    search_api_url: 'https://search.example.test/search',
    web_fetch_proxy_url: 'https://proxy.example.test/?url=',
    rag_force_tfidf: true,
  });
  assert.ok(persistEvents.some((e) => e.kind === 'settings' && e.key === 'runtime'));
  const kbForcedTFIDF = await rpcOk('knowledge.list');
  assert.equal(kbForcedTFIDF.mode, 'tfidf', 'With rag_force_tfidf=true, mode must be tfidf');

  // 6. Knowledge Base: addText, upload (compressed zlib PDF), search, delete
  persistEvents.length = 0;
  await rpcOk('knowledge.addText', {
    name: 'architecture.md',
    text: 'Flintway Web runs Go core inside WebAssembly with IndexedDB persistence.',
  });
  const pdfBuf = buildCompressedPDF('Flintway Zlib PDF Knowledge Content');
  const kbUpload = await rpcOk('knowledge.upload', {
    files: [
      {
        name: 'guide.pdf',
        mime: 'application/pdf',
        bytesBase64: pdfBuf.toString('base64'),
      },
    ],
  });
  assert.equal(kbUpload.total_docs, 2);
  assert.ok(persistEvents.some((e) => e.kind === 'knowledge' && e.key === 'docs'));

  const searchRes = await rpcOk('knowledge.search', { query: 'Zlib PDF Knowledge', top_k: 3 });
  assert.ok(searchRes.results.length >= 1);
  assert.equal(searchRes.results[0].source, 'guide.pdf');
  assert.ok(searchRes.results[0].text.includes('Flintway Zlib PDF Knowledge Content'));

  const pdfDocId = kbUpload.documents.find((d) => d.name === 'guide.pdf').id;
  const kbAfterDel = await rpcOk('knowledge.delete', { id: pdfDocId });
  assert.equal(kbAfterDel.total_docs, 1);

  // 7. upload.process (text + compressed PDF)
  const uploadedAtts = await rpcOk('upload.process', {
    files: [
      {
        name: 'note.txt',
        mime: 'text/plain',
        bytesBase64: Buffer.from('Hello Wasm Upload', 'utf8').toString('base64'),
      },
      {
        name: 'doc.pdf',
        mime: 'application/pdf',
        bytesBase64: buildCompressedPDF('Compressed Attachment PDF Text').toString('base64'),
      },
    ],
  });
  assert.equal(uploadedAtts.files.length, 2);
  assert.equal(uploadedAtts.files[0].kind, 'text');
  assert.equal(uploadedAtts.files[0].text, 'Hello Wasm Upload');
  assert.equal(uploadedAtts.files[1].kind, 'document');
  assert.ok(uploadedAtts.files[1].text.includes('Compressed Attachment PDF Text'));

  // 8. Concurrent 2-session startChatStream + ask_user_question HITL isolation
  const sessA = (await rpcOk('sessions.create', { title: 'Session A' })).id;
  const sessB = (await rpcOk('sessions.create', { title: 'Session B' })).id;

  const eventsA = [];
  const eventsB = [];
  let askAnswered = false;

  const streamAPromise = wasm.startChatStream(
    JSON.stringify({ session_id: sessA, message: 'ASK_USER_SESSION_A' }),
    (eventName, dataJSON) => {
      const data = JSON.parse(dataJSON);
      eventsA.push({ eventName, data });
      if (eventName === 'ask_user' && data.ask_id && !askAnswered) {
        askAnswered = true;
        // Submit answer asynchronously while Session B also runs concurrently
        setTimeout(() => {
          void rpcOk('chat.submitAskUser', {
            ask_id: data.ask_id,
            answers: { 请选择部署配色: '蓝色方案' },
          });
        }, 20);
      }
    }
  );

  const streamBPromise = wasm.startChatStream(
    JSON.stringify({ session_id: sessB, message: 'CONCURRENT_SESSION_B' }),
    (eventName, dataJSON) => {
      eventsB.push({ eventName, data: JSON.parse(dataJSON) });
    }
  );

  const [rawResA, rawResB] = await Promise.all([streamAPromise, streamBPromise]);
  const resA = JSON.parse(rawResA);
  const resB = JSON.parse(rawResB);
  assert.equal(resA.ok, true, `Session A stream failed: ${resA.error}`);
  assert.equal(resB.ok, true, `Session B stream failed: ${resB.error}`);

  const textA = eventsA
    .filter((e) => e.eventName === 'chunk')
    .map((e) => e.data.text)
    .join('');
  const textB = eventsB
    .filter((e) => e.eventName === 'chunk')
    .map((e) => e.data.text)
    .join('');
  assert.ok(textA.includes('蓝色方案'), `Session A expected ask_user answer, got: ${textA}`);
  assert.ok(textB.includes('Session B 并发回复完成'), `Session B expected concurrent reply, got: ${textB}`);
  assert.equal(
    eventsB.some((e) => e.eventName === 'ask_user'),
    false,
    'Session B must not receive Session A ask_user event'
  );

  // 9. chat.stop cancellation
  const sessC = (await rpcOk('sessions.create', { title: 'Session C Stop' })).id;
  const eventsC = [];
  let stopTriggered = false;
  const streamCPromise = wasm.startChatStream(
    JSON.stringify({ session_id: sessC, message: 'SLOW_HANG_TEST' }),
    (eventName, dataJSON) => {
      const data = JSON.parse(dataJSON);
      eventsC.push({ eventName, data });
      if (eventName === 'chunk' && !stopTriggered) {
        stopTriggered = true;
        setTimeout(() => {
          void rpcOk('chat.stop', { session_id: sessC });
        }, 20);
      }
    }
  );
  const resC = JSON.parse(await streamCPromise);
  assert.equal(resC.aborted, true, `Expected chat.stop to abort stream C, got: ${JSON.stringify(resC)}`);
  const doneC = eventsC.find((e) => e.eventName === 'done');
  assert.ok(doneC && doneC.data.aborted === true, 'Expected done event with aborted=true');

  // 10. Browser CORS / unreachable endpoint error surfacing (plus failover persistence check)
  const corsFetchRes = await rpc('models.fetch', {
    base_url: 'https://cors-blocked.example.test/v1',
    api_key: 'sk-cors-secret',
  });
  assert.equal(corsFetchRes.ok, false);
  assert.ok(
    corsFetchRes.error.includes('CORS') || corsFetchRes.error.includes('跨域'),
    `Expected explicit CORS guidance in models.fetch error, got: ${corsFetchRes.error}`
  );
  assert.equal(corsFetchRes.error.includes('sk-cors-secret'), false, 'Error must not leak API key');

  // Remove fallback models so cors-blocked-model cannot fail over to mockServer
  await rpcOk('models.add', {
    model: 'cors-blocked-model',
    base_url: 'https://cors-blocked.example.test/v1',
    api_key: 'sk-cors-secret',
  });
  await rpcOk('models.set', { model: 'cors-blocked-model' });
  await rpcOk('models.groups.delete', { id: 'grp_mock' });
  await rpcOk('models.remove', { model: 'mock-standalone' });

  const corsStreamEvents = [];
  const corsStreamRes = JSON.parse(
    await wasm.startChatStream(
      JSON.stringify({ session_id: sessC, message: 'hello cors' }),
      (eventName, dataJSON) => {
        corsStreamEvents.push({ eventName, data: JSON.parse(dataJSON) });
      }
    )
  );
  assert.equal(corsStreamRes.ok, false);
  const corsErrEvent = corsStreamEvents.find((e) => e.eventName === 'error');
  assert.ok(corsErrEvent, 'Expected error event on CORS failure');
  assert.ok(
    corsErrEvent.data.error.includes('CORS') || corsErrEvent.data.error.includes('跨域'),
    `Expected explicit CORS guidance in stream error, got: ${corsErrEvent.data.error}`
  );
  assert.equal(
    corsErrEvent.data.error.includes('模型服务连接异常'),
    false,
    'CORS error must not be swallowed into generic 模型服务连接异常'
  );
  assert.equal(corsErrEvent.data.error.includes('sk-cors-secret'), false, 'Stream error must not leak API key');

  // Verify meta.get & tools.list & metrics.get
  const toolsRes = await rpcOk('tools.list');
  const toolNames = toolsRes.tools.map((t) => t.name);
  for (const requiredTool of ['get_time', 'search', 'web_fetch', 'search_knowledge', 'ask_user_question']) {
    assert.ok(toolNames.includes(requiredTool), `Missing expected Wasm tool: ${requiredTool}`);
  }
  const metricsRes = await rpcOk('metrics.get');
  assert.ok(metricsRes.total_requests >= 3, 'Metrics should track requests');

  console.log('[test-wasm] ALL Wasm integration tests passed!');
  mockServer.close();
  void goRunPromise;
  process.exit(0);
} catch (err) {
  mockServer.close();
  console.error('[test-wasm] FAILED:', err);
  process.exit(1);
}
