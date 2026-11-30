import assert from 'node:assert/strict';
import test from 'node:test';
import { blocksFromBody, blocksText, normalizeBlocks } from '../../backend/local/src/stella-documents.js';
import { addSection, moveInSections, sectionRange, toggleSectionBreak } from '../../backend/local/src/document-blocks.mjs';

const p = (id, text, groupId, type = 'paragraph') => ({ id, type, text, checked: false, ...(groupId && { groupId }) });

test('문단 블록: 같은 문단은 줄바꿈 하나, 그 밖은 빈 줄로 본문을 만들고, 문단 없는 기존 문서 본문은 그대로다', () => {
  const legacy = [p('a', '첫 줄'), p('b', '둘째 줄'), { id: 't', type: 'task', text: '할 일', checked: true }];
  assert.equal(blocksText(legacy), '첫 줄\n\n둘째 줄\n\n[x] 할 일');
  const grouped = normalizeBlocks([p('a', '시험공부', 'g1', 'heading'), p('b', '자료구조', 'g1', 'bullet'), p('c', '운영체제', 'g2')]);
  assert.deepEqual(grouped.map(b => b.groupId), ['g1', 'g1', 'g2']);
  assert.equal(blocksText(grouped), '시험공부\n• 자료구조\n\n운영체제');
});

test('본문에서 문단과 문장을 되살리고, 되돌린 결과가 본문과 다르면 쓰지 않는다', () => {
  const body = '시험공부\n• 자료구조\n[ ] 기출\n\n운영체제';
  const blocks = blocksFromBody(body);
  assert.equal(blocksText(blocks), body);
  assert.deepEqual(blocks.map(b => [b.type, b.groupId ?? '-']), [['paragraph', 'body-g0'], ['bullet', 'body-g0'], ['task', 'body-g0'], ['paragraph', '-']]);
  assert.deepEqual(blocksFromBody(body).map(b => b.id), blocks.map(b => b.id));
  assert.equal(blocksFromBody('한 줄'), null);
  assert.equal(blocksText(blocksFromBody('a\n\n\nb')), 'a\n\n\nb');
  assert.equal(blocksText(blocksFromBody('a\n\nb')), 'a\n\nb');
});

test('새 문단, 나누기·합치기, 문단 경계를 넘는 이동', () => {
  let blocks = [p('a', 'A', 'g1'), p('b', 'B', 'g1'), p('c', 'C', 'g2')];
  blocks = addSection(blocks, 'a', p('n', ''), 'g3');
  assert.deepEqual(blocks.map(b => b.id), ['a', 'b', 'n', 'c']);
  assert.deepEqual(sectionRange(blocks, 'b'), [0, 2]);
  const split = toggleSectionBreak(blocks, 'b', 'g4');
  assert.deepEqual(split.map(b => b.groupId), ['g1', 'g4', 'g3', 'g2']);
  const merged = toggleSectionBreak(split, 'b', 'g5');
  assert.deepEqual(merged.map(b => b.groupId), ['g1', 'g1', 'g3', 'g2']);
  // 문단 첫 블록을 위로: 자리는 그대로, 앞 문단으로 들어간다
  const up = moveInSections(merged, 'n', -1);
  assert.deepEqual([up.map(b => b.id), up.map(b => b.groupId)], [['a', 'b', 'n', 'c'], ['g1', 'g1', 'g1', 'g2']]);
  // 문단 안에서는 자리를 바꾼다
  assert.deepEqual(moveInSections(up, 'b', -1).map(b => b.id), ['b', 'a', 'n', 'c']);
  // 문단 없는 기존 블록끼리는 예전처럼 자리를 바꾼다
  assert.deepEqual(moveInSections([p('x', 'X'), p('y', 'Y')], 'y', -1).map(b => b.id), ['y', 'x']);
});

test('AI 문단 추가: 확인 카드 승인 후 문서 끝에 새 문단으로 저장하고, 근거 없는 문장은 막는다', async t => {
  const { setup } = await import('../../backend/local/tests/helpers.mjs');
  const { createStellaDocumentStore } = await import('../../backend/local/src/stella-documents.js');
  const { createDocumentWorkspace } = await import('../../frontend/Frontend_UI/src/integration/documentWorkspace.mjs');
  const { planItemCommand } = await import('../../frontend/Frontend_UI/src/features/stella/itemCommands.mjs');
  const { runTool } = await import('../../frontend/Frontend_UI/src/features/ai/toolRegistry.mjs');
  const { validateToolCall } = await import('../../frontend/Frontend_UI/src/features/ai/toolValidator.mjs');
  const { store, db } = setup();
  t.after(() => db.closeSync());
  const content = createStellaDocumentStore({ db, store });
  const prefs = new Map();
  const documents = createDocumentWorkspace({ store, content, read: (key, fallback) => prefs.get(key) ?? fallback, write: (key, value) => prefs.set(key, value) });
  const rt = { store, documents, closedSpaces: new Set() };
  const memo = store.addMemo({ title: '시험공부', body: '기존 내용' });
  const items = [{ type: '제목', text: '발표 준비' }, { type: '체크', text: '자료 검토' }];
  const request = '시험공부 문서에 발표 준비 제목이랑 자료 검토 체크 항목으로 문단 추가해줘';
  assert.equal(validateToolCall({ name: 'add_section', arguments: { document: '시험공부', items } }, { request, memos: [{ title: '시험공부' }] }).ok, true);
  assert.equal(validateToolCall({ name: 'add_section', arguments: { document: '시험공부', items: [{ type: '문단', text: '지어낸 문장' }] } }, { request, memos: [{ title: '시험공부' }] }).code, 'UNGROUNDED_VALUE');
  const { proposal } = runTool({ name: 'add_section', arguments: { document: '시험공부', items } });
  planItemCommand(rt, proposal.command, { memoId: memo.id, canWrite: () => true }).approve(rt);
  const saved = store.getMemo(memo.id);
  assert.equal(saved.body, '기존 내용\n\n발표 준비\n[ ] 자료 검토');
  const blocks = documents.blocksFor(saved);
  assert.deepEqual(blocks.map(b => b.type), ['paragraph', 'heading', 'task']);
  assert.equal(blocks[1].groupId, blocks[2].groupId);
});

test('문단 단위 이동·복제·삭제', async () => {
  const { moveSection, duplicateSection, deleteSection } = await import('../../backend/local/src/document-blocks.mjs');
  const blocks = [p('a', 'A', 'g1'), p('b', 'B', 'g1'), p('c', 'C'), p('d', 'D', 'g2'), p('e', 'E', 'g2')];
  assert.deepEqual(moveSection(blocks, 'd', -1).map(b => b.id), ['a', 'b', 'd', 'e', 'c']);
  assert.deepEqual(moveSection(blocks, 'a', 1).map(b => b.id), ['c', 'a', 'b', 'd', 'e']);
  assert.equal(moveSection(blocks, 'a', -1), blocks);
  let n = 0;
  const dup = duplicateSection(blocks, 'b', () => 'x' + ++n, 'g9');
  assert.deepEqual(dup.map(b => [b.id, b.groupId ?? '-']), [['a', 'g1'], ['b', 'g1'], ['x1', 'g9'], ['x2', 'g9'], ['c', '-'], ['d', 'g2'], ['e', 'g2']]);
  assert.deepEqual(deleteSection(blocks, 'e').map(b => b.id), ['a', 'b', 'c']);
  assert.throws(() => deleteSection([p('a', 'A', 'g1'), p('b', 'B', 'g1')], 'a'), /마지막 문단/);
});
