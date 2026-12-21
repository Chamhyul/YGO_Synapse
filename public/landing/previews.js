// 예시 화면은 앱의 번역과 색상 토큰을 공유한다. 스크립트가 없으면 기존 캡처를 유지한다.
YgoI18n.standalone.then(region => {
  const { label: t, text: msg, quantity } = YgoI18n;
  const blue = t('푸른 눈의 백룡');
  const binder = t('컬렉션 바인더');
  const deck = t('푸른 눈 덱');
  const trade = t('교환용 박스');
  const rarity = t('패러렐(노멀)');
  const number = 'GPC1-KR002';

  function box(style, ...children) {
    const element = document.createElement('div');
    element.className = style;
    element.append(...children);
    return element;
  }
  const row = (...items) => box('sample-row', ...items.map(item =>
    typeof item === 'string' ? box('', item) : item));
  const title = name => box('sample-title', t(name));
  const icon = name => box('material-icons', name);
  const chip = value => box('sample-chip', value);
  const action = key => box('sample-action', t(key));
  const field = (key, value) => box('sample-field', t(key), box('sample-input', value));
  const header = key => row(title(key), icon('close'));

  function card(mode) {
    const moving = mode === 'move';
    const adding = mode === 'direct';
    const detail = box('sample-card',
      row('1 ｜', title(blue), box('sample-number', number), icon('library_add'), icon('delete')),
      row('3rd', rarity, box('sample-location', moving ? deck + ' → ' + binder : deck), quantity(adding ? 3 : 1)));
    const addRow = box('sample-add', row('+ ' + t('입력란 추가'), box('sample-input', '−　x1　+')));
    if (adding) {
      addRow.append(options());
      const editor = box('sample-panel sample-editor', header('카드 정보'), field('카드 이름', blue),
        field('카드 번호', number), row(field('일러스트', '3rd'), field('레어도', rarity)),
        row(field('보관 위치', deck), field('수량', 'x3')), box('sample-center', '‹　 1 / 1　 +'));
      return box('sample-registration', detail, addRow, editor);
    }
    return box('sample-registration', detail, addRow);
  }

  function options(selected) {
    const entries = [['photo', '사진 등록'], ['pack', '팩 검색'], ['deck', '덱코드']];
    return box('sample-options', ...entries.map(([key, label], index) =>
      box(selected === key ? 'sample-selected' : '', [icon('photo_camera'), icon('inventory_2'), box('', '123')][index], t(label))));
  }

  function lookup(kind) {
    const photo = kind === 'photo';
    const content = photo
      ? box('sample-upload', icon('add_photo_alternate'), title('카드가 보이는 사진을 추가하세요'),
        t('이미지를 이곳에 놓거나 파일을 선택하세요.'), action('이미지 업로드'))
      : box('sample-lookup', row(box('sample-input', t(kind === 'deck' ? '뉴런 덱 코드' : '팩 이름 검색')), chip(icon('search'))), chip(t('추가')));
    return box('sample-tools', box('sample-add', '+ ' + t('입력란 추가')), options(kind),
      box('sample-panel', header(photo ? '사진 등록' : kind === 'pack' ? '팩 검색' : '덱코드'), content));
  }

  function dashboard() {
    const total = (key, n) => box('sample-total', t(key), title(quantity(n)));
    const stats = (key, rows) => box('sample-stats', title(key),
      box('sample-panel', ...rows.map(([label, n]) => row(label, chip(quantity(n))))));
    return box('sample-dashboard', total('보유 카드 수량', 21), total('보유 카드 종류', 10),
      stats('보관 위치별 수량', [[binder, 10], [deck, 3], [trade, 3]]),
      stats('레어도별 수량', [[t('레어'), 1], [t('노멀'), 5], [t('울트라 레어'), 11], [rarity, 4]]));
  }

  function inventory() {
    const table = box('sample-list');
    const line = (...values) => box('sample-line', ...values.map(value => box('', value)));
    table.append(line(...['카드 이름', '카드 번호', '레어도', '수량', '보관 위치'].map(key => t(key) + ' ▾')));
    for (const [name, code, type, amount, place] of [
      ['블랙 매지션', 'LPST-KR001', '울트라 레어', 1, binder],
      ['블랙 매지션', 'LPST-KR001', '울트라 레어', 2, trade],
      ['붉은 눈의 흑룡', 'LPST-KR004', '울트라 레어', 1, binder],
      ['붉은 눈의 흑룡', 'LPST-KR004', '울트라 레어', 2, trade],
      ['가짜 함정', 'BP1-KR164', '노멀', 1, binder],
      ['푸른 눈의 백룡', number, '패러렐(노멀)', 1, binder],
      ['푸른 눈의 백룡', number, '패러렐(노멀)', 3, deck],
      ['죽은 자의 소생', '26IM-KRB26', '노멀', 1, binder],
      ['마법 제거', 'SKE-KR028', '노멀', 1, binder],
      ['죽은 자의 소생', '26IM-KRB26', '노멀', 1, deck],
      ['욕망의 항아리', '15AY-KRB26', '울트라 레어', 1, binder],
      ['욕망의 항아리', '15AY-KRB26', '울트라 레어', 2, trade],
      ['도굴꾼 구울', 'LOB-K065', '레어', 1, binder],
      ['블랙홀', 'QCCU-KR195', '울트라 레어', 1, binder],
      ['블랙홀', 'QCCU-KR195', '울트라 레어', 1, deck],
      ['게일 도그라', 'SD41-KR021', '노멀', 1, binder]
    ]) table.append(line(t(name), code, t(type), quantity(amount), place));
    return table;
  }

  function search() {
    const stats = [['속성', t('빛')], ['종족', t('드래곤족')], ['레벨', '★ 8'],
      ['공격력', '3000'], ['수비력', '2500'], ['펜듈럼 스케일', '–']];
    return box('sample-panel sample-search', title(blue), msg`(검색 번호: ${number})`,
      box('sample-attributes', ...stats.flatMap(([key, value]) => [box('', t(key)), box('', value)])),
      chip(t('일반')), box('sample-effect', title('[카드 텍스트]'),
        t('높은 공격력을 자랑하는 전설의 드래곤. 어떠한 상대라도 분쇄해 버리는 파괴력은 상상을 초월한다.')));
  }

  function camera() {
    // 원본 사진 부분만 표시한다. 실물 카드에 인쇄된 글자는 판본 그대로 유지한다.
    const photo = box('sample-photo');
    return box('sample-panel', row(title('사진 검색'), msg`총 ${2}장 확인`, icon('close')), photo,
      row(chip(t('전체 보기')), chip('+ ' + t('영역 추가'))), row(t('이미지 변경'), action('분석 시작')));
  }

  function transfer(kind) {
    const importing = kind === 'import';
    const panel = box('sample-panel', header(importing ? '카드 데이터 가져오기' : '카드 데이터 내보내기'));
    if (importing) panel.append(box('sample-options', box('sample-selected', t('파일')), box('', t('구글 시트'))),
      row(chip(t('파일 선택')), 'Excel · CSV'),
      t('수량 열이 없으면 행마다 1장으로 가져옵니다. 위치 유형 열이 없으면 새 위치는 보관함으로 만들고, 기존 위치는 유형을 유지합니다.'));
    else panel.append(t('보유 카드와 위치 유형을 CSV 파일로 저장합니다. 빈 위치는 수량이 0인 행으로 저장합니다.'),
      box('sample-total', t('전체 보유 카드'), title(quantity(21))));
    panel.append(row(t('취소'), action(importing ? '가져오기' : '내보내기')));
    return panel;
  }

  function preview(kind) {
    switch (kind) {
      case 'search': return search();
      case 'camera-cards': return camera();
      case 'photo': case 'pack': case 'deck': return lookup(kind);
      case 'direct': case 'move': case 'discard': return card(kind);
      case 'location': return box('sample-places', ...[[binder, 10], [deck, 5], [trade, 6]].map(([name, n]) =>
        box('sample-panel', icon(name === deck ? 'style' : 'inventory_2'), title(name),
          t(name === deck ? '덱' : '보관함') + ' • ' + quantity(n))));
      case 'dashboard': return dashboard();
      case 'list': return inventory();
      case 'import': case 'export': return transfer(kind);
    }
  }

  for (const picture of document.querySelectorAll('picture[data-screen]')) {
    const { screen } = picture.dataset;
    if (region === 'ko' && ['camera-cards', 'search', 'photo', 'pack', 'deck', 'import'].includes(screen)) continue;
    const content = preview(screen);
    if (!content) continue;
    const frame = box(picture.className, box('sample-ui', content));
    frame.dataset.screen = screen;
    if (picture.dataset.mobileScreen) frame.dataset.mobileScreen = picture.dataset.mobileScreen;
    frame.setAttribute('role', 'img');
    frame.setAttribute('aria-label', picture.querySelector('img').alt);
    picture.replaceWith(frame);
  }
});
