'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { fixture, call } = require('./commonWriterFixture.cjs');
async function setup() {
  const f = await fixture(); await f.binding.transition.initialize();
  await f.binding.repository.completeRegistration(f.uid, { terms: 'test', privacy: 'test' });
  const writer = await f.binding.transition.route(); await f.binding.transition.copy(writer);
  await f.binding.transition.drain(writer); await f.binding.transition.activate(writer);
  const routes = f.load('functions/routes/registration.js');
  const request = query => call(routes.getRegistrationStatus, { method: 'GET', query });
  assert.equal((await request({ includeUserData: 'true' })).body.initialData.membershipClaims.status, 'synced');
  return { ...f, request };
}
test('가입 조회는 인증 UID의 최신 프로필만 사용하고 미가입 계정에는 본문을 반환하지 않는다', async () => {
  const f = await setup();
  try {
    const plain = await f.request({}); assert.equal(plain.body.registered, true); assert(!Object.hasOwn(plain.body, 'initialData'));
    const routes = f.load('functions/routes/registration.js');
    const fresh = await call(routes.getRegistrationStatus, {
      method: 'GET', token: 'owner', query: { includeUserData: 'true', uid: f.uid },
    });
    assert.equal(fresh.body.registered, false); assert(!Object.hasOwn(fresh.body, 'initialData'));
    await f.binding.repository.updateNickname(f.uid, 'synthetic-new');
    const own = await f.request({ includeUserData: 'true' });
    const untrusted = await f.request({ includeUserData: 'true', uid: f.owner, initialProfile: 'untrusted-input' });
    assert.equal(own.statusCode, 200);
    assert.equal(untrusted.statusCode, 200);
    assert.equal(own.body.initialData.nickname, 'synthetic-new');
    for (const key of ['registered', 'consentVersions']) assert.deepEqual(untrusted.body[key], own.body[key]);
    for (const key of ['allCards', 'settings', 'sourceMembership', 'membershipClaims', 'amount', 'nickname', 'createdAt']) {
      assert.deepEqual(untrusted.body.initialData[key], own.body.initialData[key], key);
    }
    assert.equal(Object.hasOwn(untrusted.body, 'profile'), false);
    assert.equal(Object.hasOwn(untrusted.body.initialData, 'profile'), false);
    const journal = await f.binding.transition.inspect();
    assert.equal(journal.unresolved, 0);
    assert.equal(journal.externalUnresolved, 0);
  } finally { await f.close(); }
});
