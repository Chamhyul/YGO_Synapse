(function () {
  'use strict';
  const field = name => document.getElementById('overframe-' + name);
  if (!field('list')) return;

  const statusNames = { pending: '검수 대기', confirmed: '확정', held: '보류', needsArtwork: '전용 이미지 필요' };
  const intakeReasons = {
    unique_match:'발매판과 일치', shared_ordinary:'일반판 공유 가능', weak_shape:'구도 일치도 낮음',
    local_difference:'부분 형태 차이', insufficient_detail:'세부 비교 근거 부족', ambiguous:'후보 구분 어려움',
    other_region_closer:'다른 지역판에 더 가까움', regional_crop_difference:'지역별 확대·위치 차이',
    protected_mapping_changed:'기존 연결 확인 필요', incomplete_candidates:'후보 일부 누락',
    invalid_original:'수집 원본 오류', no_comparable_candidate:'비교 가능한 후보 없음',
    reference_unavailable:'발매 이미지 대기', no_ordinary:'같은 지역 일반판 없음',
    ordinary_unavailable:'일반판 파일 확인 필요', dedicated_possible:'OF 전용 그림 추정',
    ambiguous_ordinary:'일반판이 여러 개 일치', not_scored:'비교 대기', no_source:'원본 수집 대기',
    archived:'수집 목록에서 빠진 확정 판본',
  };
  const providers = { 'hd-arts':'HD Arts', 'master-duel':'Master Duel', yugipedia:'Yugipedia',
    release:'기존 일반판', saved:'이전 확정 이미지' };
  const types = { of:'오버프레임', ordinary:'일반판', unknown:'구분 전' };
  const kind = item => !item.intake || item.of ? 'of' : item.shape ? 'ordinary' : 'unknown';
  const auto = item => item.decision.status === 'pending' && !!item.recommended;
  const waiting = item => item.decision.status === 'pending' && item.intake === 'waiting';
  const stateName = item => auto(item) ? '자동 매칭' : waiting(item) ? '수집·비교 대기' : statusNames[item.decision.status];
  function explain(item) {
    if (!item.intake) return explanations[item.reason] || '';
    const origins = { new:'신규 판본', missing:'이미지 누락', changed:'연결 변경' };
    const parts = [origins[item.origin],intakeReasons[item.reason] || '판본 확인 필요'].filter(Boolean);
    if (item.masked) parts.push('중앙 SAMPLE 영역 제외');
    if (item.regions?.length) parts.push('차이 위치(행, 열) ' + item.regions.slice(0,5)
      .map(n => '(' + (Math.floor(n/10)+1) + ', ' + (n%10+1) + ')').join(' ') + ' / 10×10');
    for (const peer of item.peers || []) {
      const relation = {same_file:'동일 파일',regional_variant:'지역별 수정판',different_composition:'다른 구도'};
      if (relation[peer.relation]) parts.push(localeName(peer.key.split(':')[1]) + ' ' + relation[peer.relation]);
    }
    if (waiting(item) && item.retryAt) parts.push(new Date(item.retryAt).toLocaleString('ko-KR') + ' 이후 재시도 가능');
    return parts.join(' · ');
  }
  const explanations = {
    dedicated: '현재 이미지가 OF 원본과 일치하고 같은 지역 일반판은 일치하지 않습니다. 전용 그림으로 추정됩니다.',
    noCandidate: '등록된 일반판이 없습니다. 전용 이미지가 없으면 확보가 필요하다고 표시해 주세요.',
    otherRegion: '다른 지역의 일반판만 있습니다. 지역별 수정 여부를 확인해 주세요.',
    weak: '같은 지역 일반판과 일치하는 특징점이나 윤곽이 부족합니다. 전용 그림인지 확인해 주세요.',
    ambiguous: '구도가 비슷한 일반판이 여러 개입니다. 세부 형태를 확인해 주세요.',
    differentFile: '일반판과 구도는 비슷하지만 현재 파일과 다릅니다. 지역별 세부 차이를 확인해 주세요.',
    unscored: '비교할 원본이나 일반판 자료가 부족합니다.',
    match: '같은 지역 일반판과 구도가 일치합니다. 세부 형태도 확인해 주세요.',
  };
  const localeNames = { ko: '한국어', ja: '일본어', en: '영어', cn: '중국어', ae: '아시아 영어', de: '독일어',
    fr: '프랑스어', es: '스페인어', it: '이탈리아어', pt: '포르투갈어' };
  const api = '/admin/api/overframes';
  const localeName = key => localeNames[key] || key;
  let cases = [], active = null, draft = '', busy = false, conflict = false;
  let artwork = null, canPublish = false, destination = '5005';

  function matchesStatus(item, filter) {
    const status = item.decision.status;
    if (filter === 'auto') return auto(item);
    if (filter === 'waiting') return waiting(item);
    if (filter === 'pending') return status === 'pending' && !auto(item) && !waiting(item);
    if (filter !== 'unresolved') return !filter || status === filter;
    return status === 'held' || status === 'needsArtwork' || (status === 'pending' && !auto(item) && !waiting(item));
  }

  const node = (tag, text) => {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
  };

  const runStates = {success:'완료',warning:'일부 실패',failed:'실패',skipped:'중복 실행 보류'};
  const runErrors = {NETWORK_ERROR:'네트워크 연결 실패', RATE_LIMIT:'출처 요청 한도 초과',
    INVALID_PUBLIC_CATALOG:'공개 판본 정보 불일치', CARD_UNAVAILABLE:'카드 상세 조회 실패',
    INDEX_UNAVAILABLE:'HD Arts 목록 조회 실패', MAPPING_ERROR:'일부 CID 조회 실패',
    ENOSPC:'저장 공간 부족', EACCES:'파일 권한 확인 필요', ENOENT:'입력 파일 없음',
    INTERRUPTED:'실행 중단', TIMEOUT:'90분 제한 초과', INTAKE_ALREADY_RUNNING:'다른 수집 작업 실행 중',
    INTAKE_FAILED:'수집 작업 실패'};
  const runTime = ms => ms ? new Date(ms).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',
    month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}) : '없음';
  let displayedRun, polling=false;
  function renderMonitor(m,refresh=false) {
    field('monitor').hidden=!m;
    if (!m) return;
    const [last]=m.history || [];
    if (refresh) displayedRun=last?.finishedAt || 0;
    const status=m.unavailable ? m.unavailable==='disabled'?'실행 기록 없음':'상태 확인 실패'
      : m.stale?'작업 상태 확인 필요':m.runningAt?'실행 중':runStates[last?.status] || '예약됨';
    field('run-status').textContent=status;
    field('run-schedule').textContent=m.unavailable ? '' : [
      (m.interval/3600000)+'시간마다', m.runningAt?'시작 '+runTime(m.runningAt):'최근 성공 '+runTime(m.lastSuccessAt),
      '다음 실행 '+runTime(m.nextAt)+' (한국 시간)',
    ].join(' · ');
    const counts=r=>'자동 매칭 '+r.matched+' · 검수 필요 '+r.review+' · 대기 '+r.waiting+'판본';
    const reason=r=>runErrors[r.error] || r.error;
    field('run-result').textContent=last && ['success','warning'].includes(last.status)
      ? '최근 판정 결과 · '+counts(last)+' · 원본 재시도 예정 '+last.retry+'판본' : '';
    const alerts=[];
    if (m.stale) alerts.push(m.cloud ? '예약된 수집 작업이 지연됐습니다. Cloud Run 실행 기록을 확인해 주세요.' :
      '5분 이상 상태 갱신이 지연됐습니다. Docker 실행 상태를 확인해 주세요.');
    if (last?.error) alerts.push('최근 실행 · '+reason(last));
    if (last && last.finishedAt!==displayedRun) alerts.push('새 결과가 있습니다. 검수 목록에서 새로 조회해 주세요.');
    field('run-alert').textContent=alerts.join(' ');
    field('run-details').hidden=!last;
    field('run-history').replaceChildren(...(m.history || []).map(r=>{
      const row=node('li','');
      row.append(node('strong',[runTime(r.startedAt),runStates[r.status],reason(r),
        Math.max(0,Math.round((r.finishedAt-r.startedAt)/1000))+'초'].filter(Boolean).join(' · ')));
      if (['success','warning'].includes(r.status)) {
        row.append(node('span',m.cloud ? `활성 ${r.scanned}판본 · 수집 ${r.collected}종 · 비교 ${r.compared}종` :
          `목록 ${r.scanned}종 · 상세 ${r.details}종(실패 ${r.failedDetails}) · 수집 ${r.collected}종 · 비교 ${r.compared}종`),
          node('span',`신규 ${r.new} · 누락 ${r.missing} · 연결 변경 ${r.changed}판본 · `+counts(r)),
          node('span',`남은 작업 · ${m.cloud?'':'상세 '+r.pending+'종 · '}수집 ${r.collectionBacklog}종 · 비교 ${r.matchBacklog}종`));
        for (const [key,n] of Object.entries(r.sourceErrors || {})) {
          const [provider,error]=key.split('/');
          row.append(node('span',providers[provider]+' · '+(runErrors[error] || error)+' · '+n+'판본'));
        }
      }
      return row;
    }));
  }

  // 목록이나 작성 중인 검수 선택은 바꾸지 않고 실행 상태만 확인한다.
  setInterval(async()=>{
    if (busy || polling || document.hidden || field('monitor').hidden || document.getElementById('admin-content')?.hidden) return;
    polling=true;
    try {
      const response=await fetch(api+'/monitor');
      if (!response.ok) throw Error();
      const data=await response.json();
      if (!busy) renderMonitor(data.monitor);
    } catch { field('run-status').textContent='상태 확인 실패'; }
    finally { polling=false; }
  },60000);

  function filteredCases() {
    const query = field('search').value.trim().normalize('NFKC').toLowerCase();
    const filter = field('filter').value;
    const reason = field('reason').value;
    const type = field('kind').value;
    return cases.filter(item => matchesStatus(item, filter) && (!type || kind(item) === type) &&
      (!reason || (reason === 'intake' ? item.intake : (item.intake ? 'job-' : '') + item.reason === reason)) &&
      [item.name, item.cid, item.id, ...item.packs.flatMap(pack => [pack.name, ...pack.numbers])]
        .some(value => String(value).normalize('NFKC').toLowerCase().includes(query)));
  }

  function renderList() {
    const matches = filteredCases();
    const pending=cases.filter(waiting);
    const originals=pending.filter(c=>c.reason==='no_source').length;
    const references=pending.filter(c=>c.reason==='reference_unavailable').length;
    field('summary').textContent = '미해결 ' + cases.filter(c => matchesStatus(c,'unresolved')).length +
      ' · 자동 매칭 ' + cases.filter(auto).length + ' · 원본 대기 ' + originals + ' · 발매판 대기 ' + references +
      (pending.length>originals+references ? ' · 비교 대기 '+(pending.length-originals-references) : '');
    field('count').textContent = matches.length + '개';
    const unresolved = field('filter').value === 'unresolved' && !field('reason').value && !field('kind').value && !field('search').value.trim();
    field('list-status').textContent = matches.length ? '' : unresolved
      ? '미해결 항목이 없습니다. 검수 상태에서 전체를 선택하면 모든 판본을 볼 수 있습니다.'
      : '조건에 맞는 검수 항목이 없습니다.';
    field('list').replaceChildren(...matches.map(item => {
      const line = node('li', ''), button = node('button', '');
      button.type = 'button';
      button.className = 'ui-button ui-control--disabled color-disabled shape-rounded003';
      button.classList.add(item.id === active?.id ? 'color-tint-theme' : 'color-type004');
      if (item.id === active?.id) button.setAttribute('aria-current', 'true');
      button.disabled = busy;
      button.append(node('strong', item.name),
        node('small', `CID ${item.cid} · ${localeName(item.locale)} ${item.ciid}번 · ${types[kind(item)]} · ${stateName(item)}` +
          (waiting(item) && intakeReasons[item.reason] ? ' · '+intakeReasons[item.reason] : '') +
          (item.decision.upload && item.decision.upload.id === item.decision.target ? ' · 직접 업로드' : '')));
      button.addEventListener('click', () => select(item));
      line.append(button);
      return line;
    }));
  }

  function setImage(slot, url, alt) {
    const link = field(slot), image = link.querySelector('img'), empty = field(slot + '-empty');
    link.hidden = !url;
    empty.hidden = Boolean(url);
    if (!url) {
      image.removeAttribute('src');
      link.removeAttribute('href');
      return;
    }
    link.href = url;
    image.alt = alt;
    if (image.getAttribute('src') !== url) image.src = url;
  }

  function renderSelection() {
    for (const key of ['filter', 'search', 'reason', 'kind', 'refresh', 'frames']) field(key).disabled = busy;
    if (!active) return;
    const selected = artwork ? null : active.candidates.find(picture => picture.id === draft);
    setImage('chosen', artwork || selected?.image, active.name + ' 표시 이미지');
    if (artwork) field('chosen').removeAttribute('href');
    field('clear').hidden = !artwork;
    field('choose').disabled = field('clear').disabled = busy || conflict;
    const same = active.decision.status === 'confirmed' && active.decision.target === draft;
    const retry = canPublish && same && active.decision.revision > 0 && !active.applied;
    field('confirm').textContent = artwork ? '업로드 및 확정' : retry ? destination + '에 반영' : '확정';
    const score = selected?.score;
    const similarity = selected?.similarity;
    const metrics = score ? [
      `일치 특징점 ${score.inliers}/${score.total}개`, `분포 ${score.tiles}/16칸`,
      score.median != null ? `부분 윤곽 유사도 중앙값 ${score.median.toFixed(2)} · 하위 10% 경계 ${score.lower.toFixed(2)}` : '',
    ] : [];
    if (similarity) metrics.push('구도 ' + similarity.corr.toFixed(3), '윤곽 ' + similarity.edge.toFixed(3),
      '부분 형태 ' + similarity.local.toFixed(3), '하위 10% 경계 ' + similarity.lower.toFixed(3));
    field('score').textContent = metrics.filter(Boolean).join(' · ');
    field('chosen-empty').textContent = active.candidates.some(p => p.image)
      ? '아래에서 이미지를 선택해 주세요.' : '연결할 이미지가 없습니다.';
    field('needs-artwork').disabled = !!artwork || busy || conflict || active.decision.status === 'needsArtwork';
    field('confirm').disabled = busy || conflict || (!artwork && (!selected?.image || (same && !retry)));
    field('hold').disabled = !!artwork || busy || conflict || active.decision.status === 'held';
    field('target').disabled = !!artwork || busy || conflict || !active.candidates.length;
    field('target').value = artwork ? '' : draft;
  }

  function select(item, feedback = '') {
    active = item;
    artwork = null;
    field('file').value = '';
    field('result').textContent = feedback;
    const current = item?.candidates.find(picture => picture.current);
    const recommended = picture => picture && (!current || current.image === picture.image);
    draft = item?.decision.target ?? current?.id ?? item?.recommended ??
      item?.candidates.find(c => c.best)?.id ?? (item?.intake ? item.candidates[0]?.id : null) ?? '';
    conflict = false;
    field('workspace').hidden = !item;
    field('detail-empty').hidden = Boolean(item);
    field('detail-title').textContent = item?.name || '검수 상세';
    field('detail-status').textContent = item ? stateName(item) + (item.applied ? ' · ' + destination + ' 반영' : '') : '';
    field('reload').hidden = true;
    renderList();
    if (!item) {
      setImage('original', null);
      setImage('chosen', null);
      setImage('frame', null);
      renderSelection();
      return;
    }

    field('identity').textContent = `CID ${item.cid} · ${localeName(item.locale)} · 공식 일러스트 ${item.ciid}번`;
    field('analysis').textContent = explain(item);
    const isOF = kind(item) === 'of';
    field('chip').hidden = !isOF;
    field('choose').textContent = isOF ? '전용 이미지 선택' : '직접 이미지 선택';
    field('original-title').textContent = item.intake ? '발매판' : '오버프레임 원본';
    field('frame-figure').hidden = !item.frame;
    field('frames').replaceChildren(...(item.frames || []).map((url,i) => new Option('원본 ' + (i+1), url)));
    field('frames').hidden = !(item.frames?.length > 1);
    field('frames').value = item.frame || '';
    setImage('frame',item.frame,item.name + ' 오버프레임 원본');
    field('packs').replaceChildren(...item.packs.map(pack => {
      const candidate = item.candidates.find(picture => picture.id === pack.recommendation);
      const text = [pack.name, pack.numbers.join(', '), pack.rarities.join(', '),
        candidate ? `같은 팩 ${recommended(candidate) ? '추천' : '일반판'} · 일러스트 ${candidate.ciid}번` : '같은 팩에 추천 이미지 없음'].filter(Boolean);
      return node('li', text.join(' · '));
    }));
    const evidence = field('evidence');
    evidence.replaceChildren();
    if (item.evidence) {
      const link = node('a', '판본 확인 근거');
      Object.assign(link, { href: item.evidence, target: '_blank', rel: 'noopener', className: 'color-text-001' });
      evidence.append(link);
    }
    setImage('original', item.image, item.name + ' ' + field('original-title').textContent);
    const picker = field('target');
    picker.replaceChildren(new Option('이미지 선택', ''), ...item.candidates.map((picture,index) => {
      const source = [providers[picture.provider], picture.width ? picture.width + '×' + picture.height : '',
        picture.ordinaryKey ? '일반판 ' + picture.ordinaryKey.split(':')[2] + '번' : '',
        picture.id === item.recommended ? '자동 매칭' : ''].filter(Boolean).join(' · ');
      const option = new Option(picture.uploaded ? '직접 업로드한 이미지' : picture.current ? '현재 운영 이미지 유지' :
        picture.asset ? (index+1) + '. ' + (source || '수집 이미지') :
        `일러스트 ${picture.ciid}번 · ${localeName(picture.locale)}${picture.id === item.recommended && recommended(picture) ? ' · 추천' : ''}${picture.image ? '' : ' · 연결된 이미지 없음'}`, picture.id);
      option.disabled = !picture.image;
      return option;
    }));
    picker.value = draft;
    field('feedback').textContent = '';
    renderSelection();
  }

  async function load() {
    if (busy) return;
    busy = true;
    renderSelection();
    field('list-status').textContent = '목록을 불러오고 있습니다.';
    for (const button of field('list').querySelectorAll('button')) button.disabled = true;
    try {
      const response = await fetch(api);
      if (!response.ok) throw Error();
      const data = await response.json();
      cases = data.cases;
      renderMonitor(data.monitor,true);
      canPublish = !!data.canPublish;
      destination = data.environment === 'production' ? '운영 서비스' : '5005';
      field('environment').textContent = canPublish
        ? '확정한 이미지는 ' + destination + '의 검색·등록·보유 화면에 반영됩니다. 보류하거나 전용 이미지가 필요하다고 표시하면 기존 이미지 연결로 돌아갑니다.'
        : data.environment === 'local'
          ? '이미지는 운영에서 불러옵니다. 검수 결과는 5005에만 저장되며 카드 이미지에는 반영되지 않습니다.'
          : '확정한 이미지와 검수 결과는 관리자 검수 화면에만 저장됩니다.';
      const reason = field('reason'), value = reason.value;
      reason.querySelectorAll('option[data-job]').forEach(o => o.remove());
      for (const code of new Set(cases.filter(c => c.intake).map(c => c.reason))) {
        const option = new Option(intakeReasons[code] || '판본 확인 필요','job-' + code);
        option.dataset.job = '';
        reason.append(option);
      }
      reason.value = value;
      if (reason.selectedIndex < 0) reason.value = '';
      field('upload').hidden = !data.canUpload;
      const matches = filteredCases();
      select(matches.find(item => item.id === active?.id) || matches.find(item => item.decision.status === 'pending') ||
        matches.find(item => item.reason === 'weak') || matches[0]);
    } catch {
      conflict = true;
      cases = [];
      select(null);
      field('list-status').textContent = '검수 목록을 불러오지 못했습니다. 새로고침해 주세요.';
    } finally {
      busy = false;
      renderSelection();
      for (const button of field('list').querySelectorAll('button')) button.disabled = false;
    }
  }

  async function save(status) {
    if (!active || busy || conflict) return;
    busy = true;
    field('feedback').textContent = '저장 중입니다.';
    renderList();
    renderSelection();
    try {
      const response = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: active.id, revision: active.decision.revision, status, snapshot:active.snapshot,
          target: status === 'confirmed' && !artwork ? draft : null, artwork: artwork || undefined }) });
      const data = await response.json();
      if (!response.ok) {
        conflict = response.status === 409;
        field('reload').hidden = !conflict;
        throw Error(data.message || '검수 결과를 저장하지 못했습니다.');
      }
      cases = cases.map(item => item.id === data.item.id ? data.item : item);
      const matches = filteredCases();
      const message = artwork ? '이미지를 업로드하고 확정했습니다.' : `‘${statusNames[status]}’ 상태로 저장했습니다.`;
      const applied = data.item.applied ? ' ' + destination + '에 반영했습니다.' :
        active.applied ? ' ' + destination + '의 기존 연결로 돌아갔습니다.' : '';
      select(matches.includes(data.item) ? data.item : matches[0],
        `${data.item.name} · ${localeName(data.item.locale)} ${data.item.ciid}번 · ${message}${applied}`);
    } catch (error) {
      field('feedback').textContent = error.message;
    } finally {
      busy = false;
      renderList();
      renderSelection();
    }
  }

  function filterList() {
    const matches = filteredCases();
    if (busy || matches.includes(active)) renderList();
    else select(matches[0]);
  }
  field('search').addEventListener('input', filterList);
  field('filter').addEventListener('change', filterList);
  field('reason').addEventListener('change', filterList);
  field('kind').addEventListener('change', filterList);
  field('refresh').addEventListener('click', load);
  field('frames').addEventListener('change', event => setImage('frame',event.target.value,active.name + ' 오버프레임 원본'));
  field('target').addEventListener('change', event => { draft = event.target.value; renderSelection(); });
  field('choose').addEventListener('click', () => field('file').click());
  field('clear').addEventListener('click', () => {
    artwork = null;
    field('feedback').textContent = '';
    renderSelection();
  });
  field('file').addEventListener('change', async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file || busy || conflict || !active) return;
    busy = true;
    artwork = null;
    renderList();
    renderSelection();
    try {
      if (file.size > 6 * 1024 * 1024 || !/^image\/(jpeg|png|webp)$/.test(file.type)) throw Error();
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const image = new Image();
      image.src = data;
      await image.decode();
      if (image.naturalWidth * image.naturalHeight > 20000000) throw Error();
      artwork = data;
      field('feedback').textContent = '미리보기입니다. 업로드 및 확정을 누르면 저장됩니다.';
    } catch {
      field('feedback').textContent = '이미지를 읽을 수 없습니다. 형식과 크기를 확인해 주세요.';
    } finally {
      busy = false;
      renderList();
      renderSelection();
    }
  });
  field('confirm').addEventListener('click', () => save('confirmed'));
  field('needs-artwork').addEventListener('click', () => save('needsArtwork'));
  field('hold').addEventListener('click', () => save('held'));
  field('reload').addEventListener('click', load);
  load();
}());
