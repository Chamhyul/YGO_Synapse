'use strict';

// 소개 페이지에서는 공개 카드 목록과 이 브라우저의 최근 검색만 사용한다.
(() => {
  const msg = globalThis.YgoI18n?.text ?? String.raw;
  const byId = id => document.getElementById(id);
  const wrapper = byId('search-wrapper');
  const overlay = byId('mobile-search-overlay');
  const opener = byId('open-search');
  const desktop = byId('card-search');
  const mobile = byId('mobile-card-search');
  const camera = byId('desktop-photo-search-btn');
  const matching = window.YgoCardNameAutocomplete;
  const historyKey = 'recent_card_searches';
  const kinds = { Monster: '몬스터', Spell: '마법', Trap: '함정' };
  const cardCache = new Map();
  let indexLoading;

  async function json(path, signal) {
    const response = await fetch(path, { signal, credentials: 'omit' });
    if (!response.ok) throw new Error('카드 조회 실패');
    return response.json();
  }

  // 카드 검색 영역이 가까워지면 서비스와 같은 공개 색인·워커를 준비한다.
  async function prepareIndex() {
    if (!window.Worker || !window.DecompressionStream) return;
    const local = ['localhost', '127.0.0.1'].includes(location.hostname) || location.hostname.endsWith('.local');
    let directory = '/_local-card-suggestions/';
    let manifest;
    if (local) {
      manifest = json(directory + 'manifest.json').catch(() => undefined);
    } else {
      const home = await fetch('/', { credentials: 'omit' }).then(response => response.text());
      const marker = home.match(/<script id="published-card-suggestion-index" type="application\/json">([^<]+)<\/script>/);
      const snapshot = marker && JSON.parse(marker[1]);
      if (!snapshot || !/^\/_card-suggestions\/[\w-]+\/$/.test(snapshot.directory)) return;
      directory = snapshot.directory;
      manifest = Promise.resolve(snapshot.manifest);
    }
    const worker = new Worker(local ? '/card-suggestion-worker.js?v=20261220-signed-cid' : directory + 'worker.js');
    worker.postMessage({ type: 'prefetch' });
    const priority = local
      ? fetch(directory + 'priority-gzip.txt').then(r => new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).json())
      : json(directory + 'priority.json');
    window.YgoCardSuggestionStartup = { worker, manifest, priority: priority.catch(() => undefined), matchingReady: Promise.resolve() };
    const controller = document.createElement('script');
    controller.src = '/card-suggestion-index.js?v=20261209-suggestion-dispatch';
    document.head.append(controller);
  }

  function warmIndex() {
    indexLoading ??= prepareIndex().catch(() => {});
  }
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      warmIndex();
    }, { rootMargin: '200px' });
    observer.observe(byId('search'));
  }

  async function suggestions(query, signal) {
    const region = await globalThis.YgoI18n?.standalone || 'ko';
    const index = window.YgoCardSuggestionIndex;
    let rows = await index?.lookup(query, undefined, 5, signal);
    signal.throwIfAborted();
    if (!rows) {
      const params = new URLSearchParams({ q: query, locale: region, after: '0', limit: '5', mode: 'autocomplete' });
      const { cards } = await json('/api/v2/search?' + params, signal);
      const candidates = cards.flatMap(card => ['name', 'number'].flatMap(type =>
        (type === 'name' ? card.matchedNames : card.matchedNumbers)?.map(value =>
          ({ type, value, cid: card.cid, cardType: card.type, numberName: type === 'number' ? card.name : undefined })) || []));
      rows = matching.rankSuggestions(query, candidates, 5);
    }
    return Promise.all(rows.map(async row => {
      if (!row.cid || row.cardType) return row;
      const id = String(row.cid);
      let card = cardCache.get(id);
      if (!card) {
        const result = await json('/api/v2/cards/' + encodeURIComponent(id) + '?locale=' + region, signal);
        card = result.card;
        if (cardCache.size >= 32) cardCache.delete(cardCache.keys().next().value);
        cardCache.set(id, card);
      }
      const item = { ...row, cardType: card.type };
      if (row.type === 'number') {
        const locale = card.printings.find(p => p.number?.toUpperCase() === row.value.toUpperCase())?.locale;
        item.numberName = card.localizations.find(l => l.locale === locale)?.name || card.name;
        if (item.numberName !== card.name) item.koreanName = card.name;
      }
      return item;
    }));
  }

  function recent() {
    try {
      const values = JSON.parse(localStorage.getItem(historyKey) || '[]');
      return values.map(v => typeof v === 'string' ? { keyword: v } : v).filter(v => typeof v?.keyword === 'string');
    } catch { return []; }
  }

  function saveRecent(rows) {
    try { localStorage.setItem(historyKey, JSON.stringify(rows.slice(0, 5))); } catch { /* 저장 제한 브라우저 */ }
  }

  function showResult(query, row) {
    const keyword = row?.value || query.trim();
    if (!keyword) return;
    const target = row && row.isTarget !== false;
    const type = row?.type || 'auto';
    const cid = /^-?[1-9]\d{0,9}$/.test(row?.cid) && Number(row.cid) >= -2147483648 && Number(row.cid) <= 2147483647
      ? String(row.cid) : undefined;
    const params = target && cid ? { cid, ...(type === 'number' && { number: keyword }) }
      : target ? { [type === 'number' ? 'number' : 'target']: keyword } : { q: keyword };
    const record = { keyword, searchType: type, isTarget: Boolean(target), cid, cardType: row?.cardType };
    if (target && type === 'number' && (row.numberName || row.displayName)) {
      record.displayName = row.numberName || row.displayName;
    }
    saveRecent([record, ...recent().filter(r => r.keyword !== keyword)]);
    window.YgoCardSuggestionIndex?.recordSearch(keyword);
    window.open('/search?' + new URLSearchParams(params), '_blank', 'noopener,noreferrer');
  }

  function span(parent, classes, text) {
    const element = document.createElement('span');
    element.className = classes;
    if (text) element.textContent = text;
    parent.append(element);
    return element;
  }

  function label(parent, item, query) {
    const kind = globalThis.YgoI18n?.label?.(kinds[item.cardType]) ?? kinds[item.cardType];
    if (kind) {
      const tag = span(parent, 'ui-tag search-tag shape-rounded001 color-tint-neutral' + (kind.length === 2 ? ' search-tag--spaced' : ''));
      span(tag, '', kind);
    }
    if (item.numberName) {
      const names = span(parent, 'search-number-suggestion');
      span(names, 'color-text-001', item.numberName);
      if (item.koreanName) names.append(Object.assign(document.createElement('small'), { textContent: item.koreanName, className: 'color-text-002' }));
      return;
    }
    const text = span(parent, 'color-text-001');
    const chars = Array.from(item.value);
    const offsets = [];
    const normalized = chars.map((ch, i) => {
      const part = Hangul.disassemble(matching.normalize(ch)).join('');
      for (let j = 0; j < part.length; j++) offsets.push(i);
      return part;
    }).join('');
    const term = Hangul.disassemble(matching.normalize(query)).join('');
    const at = normalized.indexOf(term);
    if (!term || at < 0) { text.textContent = item.value; return; }
    const start = offsets[at], end = offsets[at + term.length - 1] + 1;
    text.append(chars.slice(0, start).join(''));
    span(text, 'text-match color-text-001', chars.slice(start, end).join(''));
    text.append(chars.slice(end).join(''));
  }

  function wire(input, list, clear) {
    const isMobile = input === mobile;
    let pending, selected = -1, items = [];
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', list.id);
    input.setAttribute('aria-expanded', 'false');
    list.setAttribute('role', 'listbox');
    function expand(open) {
      list.classList.toggle('active', open);
      input.setAttribute('aria-expanded', String(open));
      if (!isMobile) {
        wrapper.classList.toggle('search-suggestions-resizing', open && wrapper.classList.contains('active'));
        wrapper.classList.toggle('active', open);
        wrapper.style.setProperty('--dropdown-height', (open ? Math.min(list.scrollHeight, 250) : 0) + 'px');
      }
    }
    function reset() {
      selected = -1;
      items = [];
      list.replaceChildren();
      input.removeAttribute('aria-activedescendant');
    }
    function close() {
      pending?.abort();
      expand(false);
      reset();
      if (!isMobile) camera.hidden = !camera.matches(':focus-visible');
    }
    function run(item) {
      showResult(input.value, item);
      if (isMobile) dismiss();
      else { input.blur(); close(); }
    }
    function render(rows, query, message) {
      reset();
      items = rows;
      rows.forEach((item, index) => {
        const li = document.createElement('li');
        li.id = list.id + '-' + index;
        li.setAttribute('role', 'option');
        li.className = query ? 'text-suggest color-type004' : isMobile ? 'mobile-recent-item' : 'recent-item-row color-type004';
        if (query) label(li, item, query);
        else {
          const name = document.createElement(isMobile ? 'button' : 'span');
          if (isMobile) {
            name.type = 'button';
            name.className = 'ui-button color-type004 mobile-recent-select';
          }
          li.append(name);
          label(name, item, '');
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'ui-button ui-button--text color-text-002 item-delete-btn';
          remove.setAttribute('aria-label', item.value + ' · ' + msg`검색 기록 삭제`);
          remove.innerHTML = '<i class="material-icons" aria-hidden="true">close</i>';
          remove.addEventListener('click', event => {
            event.stopPropagation();
            saveRecent(recent().filter(r => r.keyword !== item.value));
            update();
            const actions = list.querySelectorAll('.item-delete-btn');
            const next = event.detail === 0 && actions[Math.min(index, actions.length - 1)];
            (next || input).focus({ preventScroll: true });
          });
          li.append(remove);
        }
        li.addEventListener('click', () => run(item));
        list.append(li);
      });
      if (!rows.length && message) list.append(Object.assign(document.createElement('li'), {
        className: 'no-result-item color-text-002', textContent: message
      }));
      list.scrollTop = 0;
      expand(Boolean(list.childElementCount));
    }
    async function update() {
      pending?.abort();
      const query = input.value.trim();
      clear.hidden = !input.value;
      if (!isMobile) camera.hidden = Boolean(query);
      if (!query) {
        render(recent().slice(0, 5).map(r => ({ ...r, value: r.keyword, type: r.searchType, isTarget: !!r.isTarget })),
          '', isMobile ? '' : '검색 기록이 없습니다.');
        return;
      }
      pending = new AbortController();
      const { signal } = pending;
      reset();
      const timer = setTimeout(() => {
        if (!signal.aborted) render([], query, msg`검색 중입니다.`);
      }, 180);
      try {
        const result = await suggestions(query, signal);
        if (!signal.aborted) render(result, query, msg`검색 결과가 없습니다.`);
      } catch {
        if (!signal.aborted) render([], query, msg`추천을 불러오지 못했습니다. 검색을 실행해 주세요.`);
      } finally { clearTimeout(timer); }
    }
    function submit() {
      const soleNumber = items.length === 1 && items[0].numberName && input.value.trim();
      if (input.value.trim() || selected >= 0) run(items[selected] || (soleNumber ? items[0] : undefined));
      else input.focus();
    }
    input.addEventListener('focus', () => { warmIndex(); update(); });
    input.addEventListener('input', update);
    input.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter') { event.preventDefault(); submit(); }
      if (isMobile) return;
      if (event.key === 'Escape') input.blur();
      if (!items.length || !['ArrowUp','ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      selected = event.key === 'ArrowDown' ? (selected + 1) % items.length : (selected <= 0 ? items.length : selected) - 1;
      Array.from(list.children).forEach((li, i) => {
        li.classList.toggle('selected', i === selected);
        li.setAttribute('aria-selected', String(i === selected));
      });
      input.setAttribute('aria-activedescendant', list.children[selected].id);
      list.children[selected].scrollIntoView({ block: 'nearest' });
    });
    for (const control of [clear, list]) control.addEventListener('mousedown', e => e.preventDefault());
    clear.addEventListener('click', () => { input.value = ''; input.focus(); update(); });
    return { close, submit };
  }

  const desktopSearch = wire(desktop, byId('custom-dropdown'), byId('clear-btn'));
  const mobileSearch = wire(mobile, byId('mobile-custom-dropdown'), byId('mobile-search-clear-btn'));
  byId('search-btn').addEventListener('click', desktopSearch.submit);
  byId('search-btn').addEventListener('mousedown', event => event.preventDefault());
  const dropdown = byId('custom-dropdown');
  desktop.addEventListener('blur', event => {
    if (dropdown.contains(event.relatedTarget)) return;
    setTimeout(() => {
      if (document.activeElement !== desktop && !dropdown.contains(document.activeElement)) desktopSearch.close();
    }, 75);
  });
  camera.addEventListener('blur', () => {
    camera.hidden = true;
  });
  dropdown.addEventListener('focusout', event => {
    if (!wrapper.contains(event.relatedTarget)) desktopSearch.close();
  });
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('.search-row')) desktopSearch.close();
  });

  function setOverlay(open) {
    if (open === !overlay.hidden) return;
    overlay.hidden = !open;
    opener.setAttribute('aria-expanded', String(open));
    for (const node of document.querySelectorAll('body > :is(.topbar,main,footer,.landing-skip)')) node.inert = open;
    if (open) {
      mobile.value = '';
      void overlay.offsetHeight;
      overlay.classList.add('active');
      mobile.focus();
    } else {
      mobileSearch.close();
      overlay.classList.remove('active');
      // 뒤로가기의 브라우저 포커스 복원이 끝난 뒤 검색하기로 돌아간다.
      requestAnimationFrame(() => {
        if (overlay.hidden && document.activeElement === document.body) opener.focus({ preventScroll: true });
      });
    }
  }
  function dismiss() {
    if (history.state?.landingSearch) history.back();
    else setOverlay(false);
  }
  opener.addEventListener('click', () => {
    history.pushState({ landingSearch: true }, '');
    setOverlay(true);
  });
  overlay.querySelector('.mobile-search__back').addEventListener('click', dismiss);
  // 공통 keyboard-focus.js에서 Escape를 처리할 때 호출한다.
  window.closeMobileSearch = dismiss;
  const smallScreen = matchMedia('(max-width: 600px)');
  function restoreOverlay() {
    setOverlay(smallScreen.matches && Boolean(history.state?.landingSearch));
  }
  window.addEventListener('popstate', restoreOverlay);
  restoreOverlay();
  smallScreen.addEventListener('change', () => {
    desktopSearch.close();
    if (!overlay.hidden) dismiss();
  });
  for (const button of [camera, byId('mobile-photo-search-btn')]) {
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', () => window.open('/search?photo=1', '_blank', 'noopener,noreferrer'));
  }
})();
