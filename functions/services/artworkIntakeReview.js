'use strict';

const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');

const prefix = '/admin/overframe-media/intake/';
const hash = /^[a-f0-9]{64}$/;
const identity = /^[1-9]\d{0,9}:(ko|ja|en|ae|cn|de|es|fr|it|pt):[1-9]\d*$/;
const digest = data => createHash('sha256').update(data).digest('hex');
const changed = () => Object.assign(Error('비교 자료가 변경됐습니다. 다시 조회해 주세요.'), {
  status:409, code:'OVERFRAME_REVIEW_ERROR',
});

// 작업 목록의 파일 경로나 외부 URL을 전달하지 않는다. 검수에 등장한 해시로만 경로를 만든다.
function createIntakeReview({ directory, release, legacy, names, store, loadJobs, readMedia }) {
  async function snapshot() {
    let jobs = loadJobs ? await loadJobs() : {};
    if (!loadJobs) try {
      const queue = JSON.parse(await readFile(directory + '/queue.json', 'utf8'));
      if (queue.version !== 1 || !queue.jobs || Array.isArray(queue.jobs)) throw Error('INVALID_QUEUE');
      jobs = queue.jobs;
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const cases = new Map(legacy.map(item => [item.id, item]));
    const files = new Map();
    function add(cid, { kind, sha256, ext }) {
      if (!hash.test(sha256) || !['jpg','png','webp'].includes(ext) ||
          !['originals','references','release'].includes(kind)) throw Error('INVALID_REVIEW_IMAGE');
      const base = kind === 'release' ? release + '/' + cid : directory + '/' + kind;
      const url = prefix + cid + '/' + kind + '/' + sha256 + '.' + ext;
      files.set(url, { filename: base + '/' + sha256 + '.' + ext, sha256,
        type: 'image/' + (ext === 'jpg' ? 'jpeg' : ext) });
      return url;
    }
    for (const [id, job] of Object.entries(jobs)) {
      const { cid, locale, ciid, match: m } = job;
      if (!identity.test(id) || id !== job.key || id !== [cid,locale,ciid].join(':')) throw Error('INVALID_REVIEW_ID');
      const old = cases.get(id);
      const of = Boolean(old || m?.shape === 'overframe');
      const candidates = [...(old?.candidates || [])], frames = [];
      const reference = m?.reference?.key === id
        ? add(cid, {kind:'references',sha256:m.reference.sha256,ext:'png'}) : null;
      const scores = new Map((m?.scores || []).map(s => [s.hash, s]));
      const ordinary = new Map((m?.ordinary || []).map(p => [p.sha256, p]));
      const seen = new Set();
      function offer(asset, info) {
        const sha = asset.sha256;
        if (seen.has(sha) || sha === m?.invalidHash) return;
        seen.add(sha);
        const score = scores.get(sha);
        const ratio = info.width / info.height;
        if (score?.shape === 'overframe' || (ratio >= .65 && ratio <= .72)) {
          if (of || !m?.shape) frames.push({image:add(cid,asset), best:sha === m?.best});
          return;
        }
        const image = add(cid, asset);
        const normal = ordinary.get(sha);
        candidates.push({ id:'asset:' + sha, asset, image, ...info, best:m?.best === sha,
          ordinaryKey:normal?.key, score:normal, similarity:score && {
            corr:score.corr, edge:score.edge, local:score.local, lower:score.lower,
          } });
      }
      for (const c of job.candidates) {
        const ext = c.object?.split('.').pop();
        if (c.object !== 'originals/' + c.sha256 + '.' + ext) throw Error('INVALID_REVIEW_IMAGE');
        offer({ kind:'originals', sha256:c.sha256, ext }, {provider:c.provider,width:c.width,height:c.height});
      }
      for (const normal of ordinary.values()) {
        if (!identity.test(normal.key) || !normal.key.startsWith(cid + ':' + locale + ':') || normal.key === id)
          throw Error('INVALID_ORDINARY_KEY');
        // 같은 회차에 선택된 일반판은 배포 WebP가 아니라 수집 폴더에 있다.
        const source = jobs[normal.key]?.candidates.find(c => c.sha256 === normal.sha256);
        if (source) offer({kind:'originals',sha256:source.sha256,ext:source.object.split('.').pop()},
          {provider:source.provider,width:source.width,height:source.height});
        else offer({kind:'release',sha256:normal.sha256,ext:'webp'}, {provider:'release'});
      }
      const recommended = m?.status === 'matched' && (!of || m.display?.kind === 'ordinary')
        ? candidates.find(c => c.asset?.sha256 === m.display?.sha256)?.id : null;
      const state = recommended ? 'matched' : !m || m.status === 'waiting' ? 'waiting' : 'review';
      const frame = frames.find(f => f.best) || frames[0];
      const regions = m?.regions || m?.control?.regions?.map(r => r.index) ||
        m?.comparisons?.find(c => !c.clear)?.regions?.map(r => r.index);
      cases.set(id, { ...old, id, cid, locale, ciid, sourceId:job.sourceId, packs:old?.packs || [],
        name:job.name || old?.name || names.get(String(cid)) || '카드 ' + cid,
        snapshot:digest(JSON.stringify(job)), of, shape:m?.shape, candidates, recommended:recommended || null,
        image:reference, frame:frame?.image || old?.image, frames:frames.map(f => f.image),
        intake:state, origin:job.reason, reason:m?.reason || (job.candidates.length ? 'not_scored' : 'no_source'),
        regions, retryAt:m?.retryAt || job.nextAttemptAt, masked:m?.reference?.watermark,
        peers:m?.regionsCompared?.map(p => ({key:p.key,relation:p.relation})) });
    }
    // 수집 후보가 바뀌어도 이미 검수자가 확정한 파일은 같은 해시로 다시 표시한다.
    const { decisions } = await store.read();
    for (const [id, decision] of Object.entries(decisions)) {
      // 수집 목록에서 빠진 확정분도 다시 검수할 수 있다. 철회 직후부터 다음 수집까지 보류 상태를 유지한다.
      const archived = decision.status === 'confirmed' ? decision.publication : decision.archivedSource;
      if (!cases.has(id) && identity.test(id) && archived) {
        const [cid,locale,number] = id.split(':');
        const {sourceId,overframe} = archived;
        cases.set(id,{id,cid,locale,ciid:Number(number),sourceId,of:overframe,
          name:decision.cardName || names.get(cid) || '카드 '+cid, shape:overframe?'overframe':'ordinary',
          packs:[],candidates:[],intake:'archived',reason:'archived',snapshot:digest(JSON.stringify(archived))});
      }
      const item = cases.get(id);
      if (!item || !decision.asset || decision.target !== 'asset:' + decision.asset.sha256 ||
          item.candidates.some(c => c.id === decision.target)) continue;
      cases.set(id, {...item,candidates:[...item.candidates, {id:decision.target,asset:decision.asset,
        image:add(item.cid,decision.asset),provider:'saved'}]});
    }
    return { cases:[...cases.values()], files };
  }

  async function read(files, url) {
    const entry = files.get(url);
    if (!entry) return null;
    try {
      const bytes = await (readMedia ? readMedia(entry.filename) : readFile(entry.filename));
      return digest(bytes) === entry.sha256 ? { bytes, type:entry.type } : null;
    } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }

  async function verify(item, target) {
    const latest = await snapshot();
    const current = latest.cases.find(c => c.id === item.id);
    if (!current || current.snapshot !== item.snapshot) throw changed();
    if (target?.asset && !await read(latest.files, target.image)) throw changed();
  }
  return { snapshot, read, verify };
}

module.exports = { createIntakeReview, prefix };
