'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../public/script.js'), 'utf8');

function loadSection(context, start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    assert.ok(from >= 0 && to > from);
    vm.runInContext(source.slice(from, to), context);
}

test('환경 설정의 보유 정보 동기화가 완료된 뒤에만 멤버십 준비를 시작한다', async () => {
    for (const success of [true, false]) {
        const userStore = { user: { uid: 'synthetic' }, settings: {} };
        const snapshot = { success, allCards: [], amount: 0, locations: {}, rarities: {}, settings: {} };
        const applied = [];
        let prepared = 0;
        const context = vm.createContext({
            UserStore: userStore,
            UIStore: { mode: 'settings' },
            AppBackend: {
                id: 'supabase',
                async request(action) {
                    assert.equal(action, 'getUserData');
                    return snapshot;
                },
            },
            authStateRevision: 1,
            callApi: (...args) => context.requestApi(...args),
            setInventorySyncStatus: status => { userStore.inventorySyncStatus = status; },
            applyUserData: result => applied.push(result),
            prepareMembershipEntry() {
                assert.equal(userStore.inventorySyncStatus, 'ready');
                prepared++;
            },
            applyAccountData() {}, applyMembershipStatus() {}, followMembershipClaims() {},
            showLoading() {}, checkAndHideInitialLoading() {}, showToast() {}, loadUserTheme() {},
            console: { error() {} },
        });
        loadSection(context, 'async function requestApi(', 'let _lastPublicRefreshAt');
        loadSection(context, 'let userDataSyncTask = null;', 'function setInventorySyncStatus(');
        loadSection(context, 'async function performUserDataSync(', 'async function syncYoutubeMembership(');

        assert.equal(await context.loadUserData(), success);
        assert.deepEqual(applied, success ? [snapshot] : []);
        assert.equal(prepared, success ? 1 : 0);
        assert.equal(userStore.inventorySyncStatus, success ? 'ready' : 'error');
    }
});
