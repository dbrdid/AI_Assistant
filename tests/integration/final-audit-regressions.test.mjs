import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setup } from '../../backend/local/tests/helpers.mjs';
import { createBridge } from '../../backend/local/src/bridge.js';
import { planItemCommand } from '../../frontend/Frontend_UI/src/features/stella/itemCommands.mjs';
import { createAiDocument } from '../../frontend/Frontend_UI/src/features/stella/aiPending.mjs';
import { planChatCommand } from '../../frontend/Frontend_UI/src/features/ai/chatCommands.mjs';
import { parseProjectRequest } from '../../frontend/Frontend_UI/src/features/ai/projectTemplate.mjs';
import { parseTaskAction, taskActionFromPlan } from '../../frontend/Frontend_UI/src/features/ai/taskChatIntent.mjs';
import { guardPlan } from '../../frontend/Frontend_UI/src/integration/recordEvidence.mjs';
import { executeChatReadTool } from '../../frontend/Frontend_UI/src/integration/chatReadTools.mjs';
import { createRelayFetch, relayKeys as appKeys, seal as appSeal } from '../../frontend/Frontend_UI/src/integration/bridgeRelay.mjs';
import { setRelayFactory, setBridgeResolver, setSessionKey, resetGatewayRuntime, listServerModels, accountBridgeUrl } from '../../frontend/Frontend_UI/src/integration/aiGateway.mjs';
import { blocksText, createStellaDocumentStore } from '../../backend/local/src/stella-documents.js';
import { createChunkedSecureStorage } from '../../frontend/Frontend_UI/src/lib/stella/secureAuthStorage.ts';

const openMemoryStore = () => setup();

test('bridge forwards newId to engine context and auto-syncs shared favorite side rows', async () => {
  const { store } = openMemoryStore();
  const wsId = store.createWorkspace({ name: '팀 공간' });
  const serverId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  store.linkWorkspace(wsId, serverId);
  store.switchWorkspace(wsId);
  const memo = store.addMemo({ title: '안건', body: '본문' });

  const seenContexts = [];
  const favCalls = [];
  let favAttempts = 0;
  const savedNotes = new Map();
  const engine = {
    async saveLocal(ctx, changes) {
      seenContexts.push(ctx);
      for (const c of changes) {
        if (c.entity === 'notes') savedNotes.set(c.id, { key: c.id, serverRevision: 1, data: { id: c.id, title: c.data?.title ?? '', body: c.data?.body ?? '', deleted_at: null } });
      }
    },
    async syncNow(ctx) { seenContexts.push(ctx); return { flush: { status: 'DONE' }, pull: { status: 'OK' } }; },
    async listLocal(_db, _ws, entity) { return entity === 'notes' ? [...savedNotes.values()] : []; },
  };
  const customNewId = () => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const bridge = createBridge({
    store, engine, db: {}, transport: {}, accountId: '11111111-1111-4111-8111-111111111111',
    newId: customNewId,
    favorites: {
      async set(srvId, ids, on) {
        favAttempts++;
        if (favAttempts === 1) throw Object.assign(new Error('offline'), { code: 'NETWORK' });
        favCalls.push({ wsId: srvId, ids, on });
      },
    },
  });

  const first = await bridge.syncWorkspace(wsId);
  assert.equal(first.status, 'OK');
  assert.ok(seenContexts.length >= 2);
  assert.equal(seenContexts[0].newId, customNewId, 'Hermes newId must be forwarded in sync context');

  // Now start auto-sync with fake timers and toggle a favorite (side-only outbox row)
  const scheduled = [];
  const timers = {
    set(fn, ms) { const id = scheduled.length + 1; scheduled.push({ id, fn, ms, cleared: false }); return id; },
    clear(id) { const item = scheduled.find(x => x.id === id); if (item) item.cleared = true; },
  };
  const results = [];
  const stop = bridge.start({ debounceMs: 50, retryMs: [100], timers, onResult: out => results.push(out) });
  // Run initial start(0)
  await scheduled.shift().fn();
  assert.equal(store.outboxCount(), 0);

  store.setFavorites([memo.id], true);
  assert.equal(store.outboxCount(), 1);
  assert.ok(scheduled.some(t => !t.cleared && t.ms === 50), 'favorite side row must schedule debounced auto-sync');

  // First attempt fails transiently -> must schedule backoff retry
  await scheduled.filter(t => !t.cleared).at(-1).fn();
  assert.equal(results.at(-1)[wsId].sideFailed, true);
  assert.ok(scheduled.some(t => !t.cleared && t.ms === 100), 'transient side row failure must schedule retry');

  // Second attempt succeeds and acks outbox
  await scheduled.filter(t => !t.cleared).at(-1).fn();
  assert.equal(favCalls.length, 1);
  assert.deepEqual(favCalls[0], { wsId: serverId, ids: [memo.id], on: true });
  assert.equal(store.outboxCount(), 0);
  stop();
});

test('trashDocument walks past trashed parent to active ancestor or root', () => {
  const { store } = openMemoryStore();
  const root = store.addMemo({ title: 'Root', body: 'r' });
  const parent = store.addMemo({ title: 'Parent', body: 'p', parentMemoId: root.id });
  const child = store.addMemo({ title: 'Child', body: 'c', parentMemoId: parent.id });
  const grand = store.addMemo({ title: 'Grand', body: 'g', parentMemoId: child.id });

  // Trash parent without promoting children (simulating bulk trash or remote delete)
  store.trashMemos([parent.id]);
  // Trashing child with trashDocument must promote grandchild to active ancestor (root), not fail with not_found
  assert.equal(store.trashDocument(child.id), true);
  assert.equal(store.getMemo(grand.id).parentMemoId, root.id);
});

test('approveProposal rejects proposals whose source memo is in Trash', () => {
  const { store } = openMemoryStore();
  const memo = store.addMemo({ title: '회의록', body: '내일 배포' });
  const [proposal] = store.addProposals([{ sourceType: 'memo', sourceId: memo.id, sourceRevision: memo.revision, kind: 'task', title: '배포', date: '2026-11-30' }]);
  store.trashMemo(memo.id);
  assert.throws(() => store.approveProposal(proposal.id), /source_changed|바뀌었|찾을 수/);
});

test('itemCommands rejects invalid calendar dates, year mismatch, digit-boundary collision, and AM/PM mismatch', () => {
  const tasks = [
    { id: 'e1', kind: 'event', title: '낭독회', date: '2026-12-02', start: '15:00', priority: '보통', alarm: '없음', status: '진행 전', revision: 1 },
  ];
  const rt = {
    store: {
      getTasks: () => tasks.slice(),
      getTask: id => tasks.find(t => t.id === id),
      updateTask(id, patch) { const t = tasks.find(i => i.id === id); Object.assign(t, patch, { revision: t.revision + 1 }); return { ...t }; },
    },
  };
  const plan = (cmd, orig) => planItemCommand(rt, cmd, { originalRequest: orig, canWrite: () => true });

  // Invalid calendar date & invalid clock time
  assert.throws(() => plan('일정 날짜 변경: 낭독회 / 2026-02-30', '낭독회를 2026-02-30으로 바꿔줘'), /유효하지 않은 날짜/);
  assert.throws(() => plan('일정 날짜 변경: 낭독회 / 2026-12-03 25:99', '낭독회를 12월 3일 25:99로 바꿔줘'), /유효하지 않은 시간/);
  // Explicit year mismatch
  assert.throws(() => plan('일정 날짜 변경: 낭독회 / 2026-12-03', '낭독회를 2027년 12월 3일로 옮겨줘'), /요청에 없는 날짜/);
  // Digit-boundary collision: "11월 2일" must NOT match "1월2일"
  assert.throws(() => plan('일정 날짜 변경: 낭독회 / 2026-01-02', '낭독회를 11월 2일로 옮겨줘'), /요청에 없는 날짜/);
  // AM/PM mismatch: "오전 4시" must NOT match "16:00"
  assert.throws(() => plan('일정 날짜 변경: 낭독회 / 2026-12-03 16:00', '낭독회를 12월 3일 오전 4시로 옮겨줘'), /요청에 없는 시간/);
  // Duration "2시간" must NOT match "14:00"
  assert.throws(() => plan('일정 날짜 변경: 낭독회 / 2026-12-03 14:00', '낭독회를 12월 3일 2시간 뒤로 옮겨줘'), /요청에 없는 시간/);
  // Minutes "4시 30분" must NOT match "16:00"
  assert.throws(() => plan('일정 날짜 변경: 낭독회 / 2026-12-03 16:00', '낭독회를 12월 3일 오후 4시 30분으로 옮겨줘'), /요청에 없는 시간/);
  // Valid case still works
  plan('일정 날짜 변경: 낭독회 / 2026-12-03 16:00', '낭독회를 12월 3일 오후 4시로 옮겨줘').approve();
  assert.equal(tasks[0].date, '2026-12-03');
  assert.equal(tasks[0].start, '16:00');
});

test('chatReadTools handles dateless tasks without "0월 0일" or crashing', () => {
  const result = executeChatReadTool(
    { name: 'list_tasks', args: { kind: 'task' } },
    {
      canRead: () => true,
      workspaceId: 'w1',
      isExcluded: () => false,
      getMemos: () => [],
      getProjects: () => [],
      getTasks: () => [
        { id: 't1', kind: 'task', title: '날짜없는 할 일', date: '', start: '', status: '진행 전', workspaceId: 'w1' },
        { id: 't2', kind: 'task', title: 'null 할 일', date: null, start: '', status: '진행 전', workspaceId: 'w1' },
      ],
    },
  );
  assert.ok(!result.text.includes('0월 0일'));
  assert.ok(result.text.includes('날짜 없음'));
});

test('chatCommands, projectTemplate, taskChatIntent, and recordEvidence reject malformed/question inputs', () => {
  const memos = [{ id: 'm1', title: '회의록', revision: 1 }];
  assert.equal(planChatCommand('새 문서 만들기: 주간 보고', { memos })?.command, '새 문서 만들기: 주간 보고');
  assert.equal(planChatCommand('“회의록” 문서에서 1번 블록을 체크로 바꿔', { memos })?.command, '1번 블록 종류 변경: 체크');

  assert.equal(parseProjectRequest('프로젝트 만들기 알려줘'), null);
  assert.equal(parseProjectRequest('A 프로젝트 추가해줘?'), null);
  assert.deepEqual(parseProjectRequest('신제품 출시 프로젝트 만들어줘'), { title: '신제품 출시' });

  assert.equal(taskActionFromPlan({ op: 'create', kind: 'event', title: '회의', date: '2026-11-30', start: '25:99' }, '2026-11-29'), null);

  const guardedAction = guardPlan({ intent: 'action', action: { op: 'create', title: '회의' }, keywords: [] }, '내일 회의 있어?');
  assert.equal(guardedAction.intent, 'search');
  assert.equal(guardedAction.action, null);

  const guardedGeneric = guardPlan({ intent: 'search', keywords: ['일정'] }, '모든 프로젝트에서 일정 찾아줘', [], ['알파']);
  assert.equal(guardedGeneric.project, null);
});

test('createAiDocument blocks closed/VIEWER spaces before inserting an orphan memo', () => {
  const { store } = openMemoryStore();
  const wsId = store.createWorkspace({ name: '닫힌 공간' });
  store.switchWorkspace(wsId);
  const closedSpaces = new Set([wsId]);
  assert.throws(
    () => createAiDocument({ store, documents: {}, closedSpaces }, { title: '제목', text: '본문' }, { write() {} }, randomUUID),
    /만들 수 없습니다/,
  );
  assert.equal(store.getMemos().length, 0, 'must not leave an orphan memo behind');
});

test('bridgeRelay deduplicates concurrent connect, ignores forged res frames, and rejects waiting requests on close', async t => {
  const digest = async bytes => new Uint8Array(createHash('sha256').update(bytes).digest());
  const KEY = randomBytes(32).toString('base64url');
  const keys = await appKeys(KEY, digest);
  const rnd = n => new Uint8Array(randomBytes(n));

  let opens = 0;
  let resHandler = null;
  let readyResolve = null;
  const sent = [];
  const openChannel = () => {
    opens++;
    return {
      ready: new Promise(r => { readyResolve = r; }),
      on: (event, cb) => { if (event === 'res') resHandler = cb; },
      send: (event, payload) => { sent.push({ event, payload }); },
      close() {},
    };
  };
  const relayFetch = createRelayFetch({ key: KEY, digest, randomBytes: rnd, openChannel, newId: randomUUID, timeoutMs: 5000 });
  const p1 = relayFetch('http://pc/v1/models');
  const p2 = relayFetch('http://pc/v1/models');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(opens, 1, 'concurrent connect() must open only one channel');
  assert.equal(sent.length, 0, 'must not send before channel.ready resolves');
  readyResolve();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(sent.length, 2);

  // Forged/corrupted res frame for req 1 must be ignored instead of killing the pending request
  resHandler({ id: sent[0].payload.id, iv: '00'.repeat(12), ct: '00'.repeat(32) });
  // Legitimate response still succeeds
  resHandler({ id: sent[0].payload.id, ...appSeal(keys.aes, { status: 200, body: '{"ok":true}' }, rnd) });
  const res1 = await p1;
  assert.equal(res1.status, 200);

  // Closing relay rejects remaining pending request cleanly
  relayFetch.close();
  await assert.rejects(p2, /닫혔습니다/);

  // aiGateway resetGatewayRuntime closes cached relays
  let closed = 0;
  t.after(() => { setRelayFactory(null); setBridgeResolver(null); setSessionKey('server', ''); });
  setRelayFactory(() => {
    const fn = async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) });
    fn.close = () => { closed++; };
    return fn;
  });
  const bid = '22222222-2222-4222-8222-222222222222';
  setBridgeResolver(async () => 'K'.repeat(43));
  await listServerModels({ serverUrl: accountBridgeUrl(bid) });
  resetGatewayRuntime();
  assert.equal(closed, 1);
});

test('Icon.js guarantees explicit fill/stroke and unique ${name}-${i} keys on every SVG child', () => {
  const iconSource = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../frontend/Frontend_UI/src/shared/components/Icon.js'),
    'utf8',
  );
  assert.match(iconSource, /const key = `\$\{name\}-\$\{i\}`/, 'SVG children must key by icon name + index to prevent Fabric native view reuse');
  assert.match(iconSource, /fill="none"\s+stroke=\{color\}/, 'stroke paths must explicitly set fill="none"');
  assert.match(iconSource, /stroke="none"/, 'filled shapes must explicitly reset stroke="none"');
});

test('QuickInputScreen.js links file.id (not file object) and guards double-tap uploads', () => {
  const src = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../frontend/Frontend_UI/src/features/quick/screens/QuickInputScreen.js'),
    'utf8',
  );
  assert.doesNotMatch(src, /ids\.push\(\s*await addAsset\(/, 'must push added.id rather than the returned file object');
  assert.match(src, /if \(added\?\.id\) ids\.push\(added\.id\)/);
  assert.match(src, /savingFilesRef\.current/);
});

test('stella-documents saveContent commits memo, original, and blocks atomically (rolls back on failure)', () => {
  const { store, db } = openMemoryStore();
  const docs = createStellaDocumentStore({ db, store });
  const memo = store.addMemo({ title: '원본 제목', body: '첫 문단' });
  // Trigger updateMemo validation failure (empty title + empty body -> empty_memo)
  assert.throws(
    () => docs.saveContent(memo.id, { title: '', body: '', blocks: [{ id: 'b1', type: 'paragraph', text: '' }] }, memo.revision),
    /empty_memo|내용/,
  );
  const origRow = db.getFirstSync('select count(*) as n from stella_document_originals where memo_id=?', [memo.id]);
  assert.equal(origRow.n, 0, 'failed saveContent must not leave dirty original snapshot');

  // Valid save stores matching blocks_revision atomically
  const saved = docs.saveContent(memo.id, {
    title: '수정 제목',
    body: '표 본문',
    blocks: [{ id: 'b1', type: 'heading', text: '표 본문' }],
  }, memo.revision);
  const metaRow = db.getFirstSync('select blocks_revision from stella_document_meta where memo_id=?', [memo.id]);
  assert.equal(metaRow.blocks_revision, saved.revision);
  assert.equal(docs.blocksFor(saved)[0].type, 'heading');
});

test('createChunkedSecureStorage splits large JWTs, migrates legacy AsyncStorage, and cleans up on removeItem', async () => {
  const sec = new Map();
  const leg = new Map();
  const secure = {
    async getItemAsync(k) { return sec.has(k) ? sec.get(k) : null; },
    async setItemAsync(k, v) { assert.ok(/^[A-Za-z0-9._-]+$/.test(k), `invalid SecureStore key: ${k}`); assert.ok(v.length <= 50); sec.set(k, v); },
    async deleteItemAsync(k) { sec.delete(k); },
  };
  const legacy = {
    async getItem(k) { return leg.has(k) ? leg.get(k) : null; },
    async setItem(k, v) { leg.set(k, v); },
    async removeItem(k) { leg.delete(k); },
  };
  const storage = createChunkedSecureStorage(secure, legacy, 50);
  const bigJwt = 'x'.repeat(135);
  // Seed legacy AsyncStorage session
  leg.set('sb-zcblwwcukkbcwmgugknl-auth-token', bigJwt);
  // First read migrates to SecureStore and removes legacy plaintext copy
  const read1 = await storage.getItem('sb-zcblwwcukkbcwmgugknl-auth-token');
  assert.equal(read1, bigJwt);
  assert.equal(leg.has('sb-zcblwwcukkbcwmgugknl-auth-token'), false, 'legacy AsyncStorage key must be deleted after migration');
  assert.ok(sec.size >= 4, 'must split across 3 chunks + count key');
  // Second read serves directly from SecureStore
  assert.equal(await storage.getItem('sb-zcblwwcukkbcwmgugknl-auth-token'), bigJwt);
  // Overwrite with smaller payload cleans up stale trailing chunk
  await storage.setItem('sb-zcblwwcukkbcwmgugknl-auth-token', 'short');
  assert.equal(await storage.getItem('sb-zcblwwcukkbcwmgugknl-auth-token'), 'short');
  assert.equal(sec.size, 2, 'stale chunks must be removed when payload shrinks');
  // Remove clears everything
  await storage.removeItem('sb-zcblwwcukkbcwmgugknl-auth-token');
  assert.equal(sec.size, 0);
  assert.equal(await storage.getItem('sb-zcblwwcukkbcwmgugknl-auth-token'), null);
});

test('atria-mcp hides ai-excluded proposals and enforces MAX_OUTPUT_CHARS cap on blocks', t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'atria-mcp-audit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'planner.db');
  const { store, db } = setup({ path: dbPath });
  db.execSync('create table if not exists integration_preferences(key text primary key,value text not null)');
  const documents = createStellaDocumentStore({ db, store });
  const secretMemo = store.addMemo({ title: '비밀 문서', body: '민감 내용' });
  const publicMemo = store.addMemo({ title: '공개 문서', body: '일반 내용' });
  const bigBlocks = Array.from({ length: 40 }, (_, i) => ({ id: `b${i}`, type: 'paragraph', text: 'A'.repeat(400) }));
  documents.saveContent(publicMemo.id, { title: '공개 문서', body: blocksText(bigBlocks), blocks: bigBlocks }, publicMemo.revision);
  db.runSync('insert into integration_preferences(key,value) values(?,?)', [`ai-excluded:${secretMemo.id}`, 'true']);
  store.addProposals([
    { sourceType: 'memo', sourceId: secretMemo.id, sourceRevision: secretMemo.revision, kind: 'task', title: '비밀 할 일', date: '2026-11-30' },
    { sourceType: 'memo', sourceId: publicMemo.id, sourceRevision: store.getMemo(publicMemo.id).revision, kind: 'task', title: '공개 할 일', date: '2026-11-30' },
  ]);
  db.closeSync();

  const mcpScript = path.resolve(import.meta.dirname, '../../tools/atria-mcp.mjs');
  const msgs = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'audit', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_proposals', arguments: {} } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_document', arguments: { id: publicMemo.id } } },
  ];
  const child = spawnSync(process.execPath, [mcpScript, '--db', dbPath], {
    input: msgs.map(m => JSON.stringify(m)).join('\n') + '\n',
    encoding: 'utf8',
    timeout: 8000,
  });
  assert.equal(child.status, 0, child.stderr);
  const replies = child.stdout.trim().split('\n').map(l => JSON.parse(l));
  const propsRes = JSON.parse(replies.find(r => r.id === 2).result.content[0].text);
  assert.equal(propsRes.some(p => p.title === '비밀 할 일'), false, 'excluded memo proposal must not leak');
  assert.equal(propsRes.some(p => p.title === '공개 할 일'), true);

  const docRes = JSON.parse(replies.find(r => r.id === 3).result.content[0].text);
  assert.equal(docRes.truncated, true);
  assert.ok(JSON.stringify(docRes.blocks).length <= 8500, 'blocks output must respect MAX_OUTPUT_CHARS cap');
});

test('release security hardening artifacts (migrations, Expo Android config/plugins, version parity) are in place', async () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const secSql = fs.readFileSync(path.join(root, 'backend/supabase/migrations/20261129000000_audit_security_hardening.sql'), 'utf8');
  const billSql = fs.readFileSync(path.join(root, 'backend/supabase/migrations/20261129000100_disable_fake_billing.sql'), 'utf8');
  assert.match(secSql, /private\.asset_visible/);
  assert.match(secSql, /private\.item_access\(p_workspace_id, v_entity, v_id/);
  assert.match(secSql, /on delete set null/i);
  assert.match(secSql, /private\.has_role\(p_workspace_id, array\['OWNER', 'EDITOR'\]\)/);
  assert.match(secSql, /extensions\.gen_random_bytes/);
  assert.match(secSql, /private\.account_can_view_item/);
  assert.match(billSql, /BILLING_DISABLED/);

  // Verify version-controlled Expo config & plugins rather than gitignored android/ build files.
  const appJson = JSON.parse(fs.readFileSync(path.join(root, 'frontend/Frontend_UI/app.json'), 'utf8'));
  const pkgJson = JSON.parse(fs.readFileSync(path.join(root, 'frontend/Frontend_UI/package.json'), 'utf8'));
  assert.match(appJson.expo.version, /^\d+\.\d+\.\d+$/);
  assert.equal(appJson.expo.android.package, 'com.stella.notionpreview');
  assert.ok(Number.isInteger(appJson.expo.android.versionCode) && appJson.expo.android.versionCode >= 19);
  assert.equal(appJson.expo.android.allowBackup, false);
  assert.ok(
    Array.isArray(appJson.expo.android.blockedPermissions)
      && appJson.expo.android.blockedPermissions.includes('android.permission.SYSTEM_ALERT_WINDOW'),
    'app.json must block SYSTEM_ALERT_WINDOW',
  );
  assert.ok(appJson.expo.plugins.includes('./plugins/with-cleartext'));
  assert.ok(appJson.expo.plugins.includes('./plugins/with-release-signing'));
  assert.equal(pkgJson.version, appJson.expo.version);

  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const withReleaseSigning = require('../../frontend/Frontend_UI/plugins/with-release-signing.js');
  const sampleGradle = `android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            signingConfig signingConfigs.debug
            minifyEnabled false
        }
    }
}`;
  const hardened = withReleaseSigning.applyReleaseSigning(sampleGradle);
  assert.match(hardened, /ATRIA_UPLOAD_STORE_FILE/);
  assert.match(hardened, /signingConfig hasReleaseKeystore \? signingConfigs\.release : signingConfigs\.debug/);
  assert.equal(withReleaseSigning.applyReleaseSigning(hardened), hardened, 'plugin transform must be idempotent');

  const acceptGuardSql = fs.readFileSync(path.join(root, 'backend/supabase/migrations/20261129000200_accept_invite_email_guard.sql'), 'utf8');
  assert.match(acceptGuardSql, /public\.accept_invite\(text\)/);
  assert.match(acceptGuardSql, /project_invites/);
});

test('secureAuthStorage enforces UTF-8 byte budget for Korean/emoji tokens and serializes concurrent writes', async () => {
  const { createChunkedSecureStorage, splitUtf8Chunks } = await import('../../frontend/Frontend_UI/src/lib/stella/secureAuthStorage.ts');
  const encoder = new TextEncoder();
  const payload = JSON.stringify({ name: '홍길동'.repeat(250), emoji: '🚀✨'.repeat(120), token: 'a'.repeat(500) });
  const chunks = splitUtf8Chunks(payload, 1800);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.join(''), payload);
  for (const chunk of chunks) {
    assert.ok(encoder.encode(chunk).length <= 1800, `chunk exceeded 1800 UTF-8 bytes: ${encoder.encode(chunk).length}`);
    assert.equal(Buffer.from(chunk, 'utf8').toString('utf8'), chunk, 'chunk must not split UTF-16 surrogate pairs');
  }

  const secureMap = new Map();
  let writeDelay = 15;
  const secure = {
    async getItemAsync(k) { return secureMap.has(k) ? secureMap.get(k) : null; },
    async setItemAsync(k, v) {
      assert.ok(encoder.encode(v).length <= 2048, 'every SecureStore item must stay <= 2048 UTF-8 bytes');
      await new Promise(r => setTimeout(r, writeDelay));
      writeDelay = Math.max(0, writeDelay - 5);
      secureMap.set(k, v);
    },
    async deleteItemAsync(k) { secureMap.delete(k); },
  };
  const legacy = { async getItem() { return null; }, async setItem() {}, async removeItem() {} };
  const store = createChunkedSecureStorage(secure, legacy, 1800);
  await Promise.all([
    store.setItem('sb-auth', '가'.repeat(900)),
    store.setItem('sb-auth', '나'.repeat(200)),
  ]);
  assert.equal(await store.getItem('sb-auth'), '나'.repeat(200), 'later serialized write must win without torn chunks');
});

test('backup.clearAll wipes memo_versions, ai_feedback, and stella_document_* tables completely', () => {
  const { db, store } = openMemoryStore();
  const docs = createStellaDocumentStore({ db, store });
  const m1 = store.addMemo({ title: '원본 문서', body: '내용 1' });
  const m2 = store.addMemo({ title: '연결 문서', body: '내용 2' });
  const updated = store.updateMemo(m1.id, { body: '내용 1 수정' });
  docs.saveContent(m1.id, { title: '원본 문서', body: '내용 1 수정', blocks: [{ id: 'b1', type: 'paragraph', text: '내용 1 수정' }] }, updated.revision);
  const wsId = store.getWorkspaces()[0].id;
  db.runSync('insert into stella_document_links(workspace_id,source_id,target_id,anchors_json) values(?,?,?,?)', [wsId, m1.id, m2.id, '{}']);
  store.recordAiFeedback({ surface: 'command', decision: 'accepted', request: '요약', output: '완료' });

  assert.ok(db.getFirstSync('select count(*) as n from memo_versions').n >= 1);
  assert.ok(db.getFirstSync('select count(*) as n from ai_feedback').n >= 1);
  assert.ok(db.getFirstSync('select count(*) as n from stella_document_meta').n >= 1);
  assert.ok(db.getFirstSync('select count(*) as n from stella_document_links').n >= 1);

  store.clearAll();
  for (const table of ['memo_versions', 'ai_feedback', 'stella_document_meta', 'stella_document_links', 'stella_document_versions', 'stella_document_originals']) {
    assert.equal(db.getFirstSync(`select count(*) as n from ${table}`).n, 0, `${table} must be empty after clearAll`);
  }
});

test('bridge sideFailed backs off side retries without blocking normal memo edits from debounced sync', async () => {
  const { store } = openMemoryStore();
  const wsId = store.createWorkspace({ name: '팀 공간' });
  const serverId = randomUUID();
  store.linkWorkspace(wsId, serverId);
  store.switchWorkspace(wsId);
  const memo = store.addMemo({ title: '초안', body: '본문' });
  store.updateMemo(memo.id, { favorite: true });

  let syncCalls = 0;
  const scheduled = [];
  const engine = {
    async saveLocal() {},
    async syncNow() { syncCalls++; return { flush: { status: 'DONE', sent: 1 }, pull: { status: 'OK', applied: 0 } }; },
    async listLocal(_db, _ws, entity) {
      if (entity !== 'notes') return [];
      return [{ key: memo.id, serverRevision: 1, data: { id: memo.id, title: '초안', body_markdown: '본문', strokes: [], created_at: new Date(memo.createdAt).toISOString(), updated_at: new Date(memo.updatedAt).toISOString(), deleted_at: null } }];
    },
  };
  const bridge = createBridge({
    store, engine, db: {}, transport: {},
    favorites: {
      async set() { throw Object.assign(new Error('network blip'), { code: 'OFFLINE' }); },
    },
  });
  const stop = bridge.start({
    debounceMs: 400,
    retryMs: [15000],
    timers: {
      set(fn, ms) { scheduled.push({ fn, ms }); return scheduled.length; },
      clear() {},
    },
  });
  try {
    // Run initial scheduled sync: normal memo syncs, favorite fails transiently -> schedules 15000ms retry
    await scheduled.shift().fn();
    assert.equal(syncCalls, 1);
    assert.equal(scheduled.at(-1).ms, 15000, 'transient favorite failure must schedule backoff retry');

    // Now edit a normal memo: must schedule 400ms debounce instead of staying blocked by sideStuck!
    store.updateMemo(memo.id, { body: '즉시 동기화돼야 하는 수정' });
    assert.equal(scheduled.at(-1).ms, 400, 'normal memo edit must not be blocked by sideFailed backoff');
  } finally {
    stop();
  }
});

test('taskChatIntent parses midnight (밤 12시) as 00:00 and preserves nouns ending in 을/를 via Hangul batchim rule', () => {
  assert.deepEqual(
    parseTaskAction('내일 밤 12시에 배포 일정 추가해줘', '2026-11-29'),
    { action: 'create', kind: 'event', fields: { kind: 'event', title: '배포', date: '2026-11-30', start: '00:00' } },
  );
  assert.deepEqual(
    parseTaskAction('내일 서울 일정 추가해줘', '2026-11-29'),
    { action: 'create', kind: 'event', fields: { kind: 'event', title: '서울', date: '2026-11-30' } },
  );
  assert.deepEqual(
    parseTaskAction('내일 가을 일정 추가해줘', '2026-11-29'),
    { action: 'create', kind: 'event', fields: { kind: 'event', title: '가을', date: '2026-11-30' } },
  );
  assert.deepEqual(
    parseTaskAction('내일 점검을 할 일 추가해줘', '2026-11-29'),
    { action: 'create', kind: 'task', fields: { kind: 'task', title: '점검', date: '2026-11-30' } },
  );
  assert.deepEqual(
    parseTaskAction('내일 회의를 일정 추가해줘', '2026-11-29'),
    { action: 'create', kind: 'event', fields: { kind: 'event', title: '회의', date: '2026-11-30' } },
  );
});

test('ai-gateway ALLOWED_CHAT_SYSTEM_SHA256 matches live frontend CHAT_SYSTEM byte-for-byte', async () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const { gatewayMessages } = await import('../../frontend/Frontend_UI/src/integration/aiGateway.mjs');
  const msg = gatewayMessages('테스트 질문', 'chat', new Date('2026-11-29T00:00:00Z'));
  const stripped = msg.system.replace(/\n오늘 날짜: \d{4}-\d{2}-\d{2} \([일월화수목금토]요일\)$/, '');
  const expectedHash = createHash('sha256').update(stripped).digest('hex');
  const gatewaySrc = fs.readFileSync(path.join(root, 'backend/supabase/functions/ai-gateway/index.ts'), 'utf8');
  assert.ok(
    gatewaySrc.includes(`ALLOWED_CHAT_SYSTEM_SHA256 = "${expectedHash}"`),
    `ai-gateway/index.ts ALLOWED_CHAT_SYSTEM_SHA256 must match live CHAT_SYSTEM sha256 (${expectedHash})`,
  );
});

test('dateless tasks are never classified overdue or formatted as NaN and billingErrorMessage maps BILLING_DISABLED', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const taskStoreSrc = fs.readFileSync(path.join(root, 'frontend/Frontend_UI/src/data/tasks/TaskStore.js'), 'utf8');
  const taskListSrc = fs.readFileSync(path.join(root, 'frontend/Frontend_UI/src/features/tasks/screens/TaskListScreen.js'), 'utf8');
  const billingSrc = fs.readFileSync(path.join(root, 'frontend/Frontend_UI/src/lib/stella/billing.ts'), 'utf8');
  assert.match(taskStoreSrc, /const end = lastDate\(t\);\s*if \(!end\) return 'upcoming';/);
  assert.match(taskListSrc, /const end = lastDate\(t\);\s*if \(!end\) return 'later';/);
  assert.match(taskListSrc, /if \(!Number\.isFinite\(n\) \|\| n < 1\) return '';/);
  assert.match(billingSrc, /BILLING_DISABLED:\s*'정식 결제 연동 준비 중/);

  const briefingSrc = fs.readFileSync(path.join(root, 'frontend/Frontend_UI/src/features/tasks/screens/BriefingScreen.js'), 'utf8');
  const spaceHomeSrc = fs.readFileSync(path.join(root, 'frontend/Frontend_UI/src/features/spaces/screens/SpaceHomeScreen.js'), 'utf8');
  const cameraSrc = fs.readFileSync(path.join(root, 'frontend/Frontend_UI/src/features/camera/screens/CameraScreen.js'), 'utf8');
  const wsStoreSrc = fs.readFileSync(path.join(root, 'frontend/Frontend_UI/src/data/workspaces/WorkspaceStore.js'), 'utf8');
  const notifSrc = fs.readFileSync(path.join(root, 'frontend/Frontend_UI/src/features/settings/screens/NotificationSettingsScreen.js'), 'utf8');
  assert.match(briefingSrc, /tasks\.filter\(\(t\) => occursOn\(t, todayKey\)\)/);
  assert.match(spaceHomeSrc, /!!t\.date && t\.date <= weekEnd/);
  assert.match(spaceHomeSrc, /disabled=\{readOnly\}/);
  assert.match(cameraSrc, /보기 전용 공간이라 새 메모를 만들 수 없어요/);
  assert.match(wsStoreSrc, /if \(ws\.serverId\)/);
  assert.match(notifSrc, /const settings = useSettings\(\)/);
});
