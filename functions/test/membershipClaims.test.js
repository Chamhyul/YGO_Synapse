'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { updateAccountClaims, membershipClaim, mergeClaims } = require('../services/membershipClaims');

test('미검증 멤버십은 active claim으로 승격하지 않으며 관리자 혜택과 분리된다', () => {
  assert.equal(membershipClaim({ membership: { status: 'active', type: 'csv' }, version: 'old' }).active, false);
  assert.deepEqual(membershipClaim({ version: '0' }), { v: 1, active: false, provider: 'none', version: '0' });
});

test('claims 전체 1000바이트 제한은 UTF-8로 검사하고 기존 claims를 버리지 않는다', () => {
  const claims = { existing: '가'.repeat(334) };
  assert.throws(() => mergeClaims(claims, {}), { code: 'MEMBERSHIP_CLAIMS_TOO_LARGE' });
  assert.equal(claims.existing.length, 334);
});

test('관리자 변경은 기존 멤버십과 별도 claims를 보존한다', async () => {
  let claims = { role: 'admin', admin: true, unrelated: { keep: 1 }, ygoMembership: { v: 1, active: true } };
  const auth = {
    async getUser() { return { customClaims: claims }; },
    async setCustomUserClaims(_uid, next) { claims = next; },
  };
  await updateAccountClaims('synthetic', { role: 'none', admin: false }, { auth, env: {} });
  assert.deepEqual(claims, { role: 'none', admin: false, unrelated: { keep: 1 }, ygoMembership: { v: 1, active: true } });
});
