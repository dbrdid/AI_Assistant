import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewReason } from '../../frontend/Frontend_UI/src/features/proposal/proposalRules.js';

test('같은 날 같은 제목은 중복, 같은 시각은 겹침 항목 이름을 받침에 맞는 조사로 알려 준다', () => {
  const none = () => null;
  const item = title => () => ({ title });
  const p = { kind: 'event', title: '리허설', date: '2026-12-07', start: '15:00' };
  assert.equal(reviewReason(p, { findDuplicate: item('리허설'), findOverlap: none }), '이미 있는 “리허설”과 같아요');
  assert.equal(reviewReason(p, { findDuplicate: none, findOverlap: item('팀 회의') }), '“팀 회의”와 시간이 겹쳐요');
  assert.equal(reviewReason(p, { findDuplicate: none, findOverlap: item('Demo') }), '“Demo”와 시간이 겹쳐요');
  assert.equal(reviewReason({ ...p, start: '' }, { findDuplicate: none, findOverlap: item('x') }), null);
});
