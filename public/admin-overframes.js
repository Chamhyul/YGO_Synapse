(function () {
  'use strict';
  const field = name => document.getElementById('overframe-' + name);
  if (!field('list')) return;

  const statusNames = { pending: '검수 대기', confirmed: '확정', held: '보류' };
  const localeNames = { ko: '한국어', ja: '일본어', en: '영어', cn: '중국어', ae: '아시아 영어', de: '독일어',
    fr: '프랑스어', es: '스페인어', it: '이탈리아어', pt: '포르투갈어' };
  const api = '/admin/api/overframes';
  const localeName = key => localeNames[key] || key;
  let cases = [], active = null, draft = '', busy = false, conflict = false;

  const node = (tag, text) => {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
  };

  function renderList() {
    const query = field('search').value.trim().normalize('NFKC').toLowerCase();
    const filter = field('filter').value;
    const matches = cases.filter(item => (!filter || item.decision.status === filter) &&
      [item.name, item.cid, item.id, ...item.packs.flatMap(pack => [pack.name, ...pack.numbers])]
        .some(value => String(value).normalize('NFKC').toLowerCase().includes(query)));
    field('count').textContent = matches.length + '개';
    field('list-status').textContent = matches.length ? '' : '조건에 맞는 검수 항목이 없습니다.';
    field('list').replaceChildren(...matches.map(item => {
      const line = node('li', ''), button = node('button', '');
      button.type = 'button';
      button.className = 'ui-button color-surface-000 shape-rounded003';
      if (item.id === active?.id) button.setAttribute('aria-current', 'true');
      button.disabled = busy;
      button.append(node('strong', item.name),
        node('small', `CID ${item.cid} · ${localeName(item.locale)} ${item.ciid}번 · ${statusNames[item.decision.status]}`));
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
    image.src = url;
  }

  function renderSelection() {
    const selected = active?.candidates.find(picture => picture.id === draft);
    setImage('chosen', selected?.image, active?.name + ' 표시 이미지');
    field('confirm').disabled = !selected?.image || busy || conflict ||
      (active.decision.status === 'confirmed' && active.decision.target === draft);
    field('hold').disabled = busy || conflict || active?.decision.status === 'held';
    field('target').disabled = busy || conflict || !active?.candidates.length;
  }

  function select(item, feedback = '') {
    active = item;
    draft = item?.decision.target ?? item?.recommended ?? '';
    conflict = false;
    field('workspace').hidden = !item;
    field('detail-empty').hidden = Boolean(item);
    field('detail-title').textContent = item?.name || '검수 상세';
    field('detail-status').textContent = item ? statusNames[item.decision.status] : '';
    field('reload').hidden = true;
    renderList();
    if (!item) return;

    field('identity').textContent = `CID ${item.cid} · ${localeName(item.locale)} · 공식 일러스트 ${item.ciid}번`;
    field('packs').replaceChildren(...item.packs.map(pack => {
      const candidate = item.candidates.find(picture => picture.id === pack.recommendation);
      const text = [pack.name, pack.numbers.join(', '), pack.rarities.join(', '),
        candidate ? `같은 팩 추천 · 일러스트 ${candidate.ciid}번` : '같은 팩에 추천 이미지 없음'].filter(Boolean);
      return node('li', text.join(' · '));
    }));
    const evidence = field('evidence');
    evidence.replaceChildren();
    if (item.evidence) {
      const link = node('a', '판본 확인 근거');
      Object.assign(link, { href: item.evidence, target: '_blank', rel: 'noopener', className: 'color-text-001' });
      evidence.append(link);
    }
    setImage('original', item.image, item.name + ' 오버프레임 원본');
    const picker = field('target');
    picker.replaceChildren(new Option('이미지 선택', ''), ...item.candidates.map(picture => {
      const option = new Option(`일러스트 ${picture.ciid}번 · ${localeName(picture.locale)}${picture.id === item.recommended ? ' · 추천' : ''}${picture.image ? '' : ' · 연결된 이미지 없음'}`, picture.id);
      option.disabled = !picture.image;
      return option;
    }));
    picker.value = draft;
    field('feedback').textContent = feedback || (item.recommendationConflict ? '팩에 따라 추천이 다릅니다. 비교할 이미지를 선택해 주세요.' : '');
    renderSelection();
  }

  async function load() {
    try {
      const response = await fetch(api);
      if (!response.ok) throw Error();
      ({ cases } = await response.json());
      select(cases.find(item => item.id === active?.id) || cases.find(item => item.recommended) || cases[0]);
    } catch {
      field('list-status').textContent = '검수 목록을 불러오지 못했습니다. 새로고침해 주세요.';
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
        body: JSON.stringify({ id: active.id, revision: active.decision.revision, status, target: draft }) });
      const data = await response.json();
      if (!response.ok) {
        conflict = response.status === 409;
        field('reload').hidden = !conflict;
        throw Error(data.message || '검수 결과를 저장하지 못했습니다.');
      }
      cases = cases.map(item => item.id === data.item.id ? data.item : item);
      select(data.item, status === 'confirmed' ? '표시할 이미지를 확정했습니다.' : '검수를 보류했습니다.');
    } catch (error) {
      field('feedback').textContent = error.message;
    } finally {
      busy = false;
      renderList();
      renderSelection();
    }
  }

  field('search').addEventListener('input', renderList);
  field('filter').addEventListener('change', renderList);
  field('target').addEventListener('change', event => { draft = event.target.value; renderSelection(); });
  field('confirm').addEventListener('click', () => save('confirmed'));
  field('hold').addEventListener('click', () => save('held'));
  field('reload').addEventListener('click', load);
  load();
}());
