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

test('구버전 채널 ID API는 인증정보·CSV·사용자 저장소를 읽지 않고 거부한다', async () => {
  const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
  const source=fs.readFileSync(path.join(__dirname,'../routes/integration.js'),'utf8');
  const begin=source.indexOf('exports.checkMembershipCsv = '),end=source.indexOf('/**',begin);
  const ctx={exports:{},onRequest:(_,fn)=>fn,setCors(){}};
  vm.runInNewContext(source.slice(begin,end),ctx);
  const res={statusCode:200,set(){},status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};
  await ctx.exports.checkMembershipCsv({method:'POST',body:{userChannelId:channel}},res);
  assert.equal(res.statusCode,410);assert.equal(res.body.success,false);
});
