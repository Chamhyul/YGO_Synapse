'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getOwnedYoutubeChannel } = require('../integrations/youtubeMembership');

const channel = 'UC' + 'a'.repeat(22);

test('YouTube는 고정 채널 조회에서 응답이 비정상일 때 임의 채널을 선택하지 않는다', async () => {
  for (const items of [[], [{ id: 'bad' }], [{ id: channel }, { id: channel }]]) {
    await assert.rejects(getOwnedYoutubeChannel('temporary-token', async (url, options) => {
      assert.equal(url, 'https://www.googleapis.com/youtube/v3/channels?part=id&mine=true&maxResults=50');
      assert.equal(options.redirect, 'error');
      assert.deepEqual(options.headers, { Authorization: 'Bearer temporary-token' });
      return { ok: true, json: async () => ({ items }) };
    }), { code: 'YOUTUBE_CHANNEL_REQUIRED' });
  }
});
