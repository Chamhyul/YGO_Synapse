/**
 * YGO Synapse - 온보딩 가이드 시스템
 * SVG Mask 기반 하이라이트 + 가이드 툴팁
 */

/* ─── 뷰포트/설정 감지 및 동적 타겟팅 헬퍼 ─── */
function getActiveViewMode() {
    return document.documentElement.classList.contains('is-mobile-device') ? 'mobile-card' : 'desktop-card';
}

function getOnboardingTarget(type, index = 0) {
    const mode = typeof UIStore !== 'undefined' ? UIStore.mode : 'add';
    const suffix = mode === 'move' || mode === 'discard' ? mode : 'general';
    const prefix = getActiveViewMode() === 'mobile-card' ? 'mobile' : 'desktop';
    const selector = '#' + prefix + '-cards-list-' + suffix;
    if (type === 'container') return selector;
    return document.querySelector(selector + ' [data-index="' + index + '"]');
}

// 화면에 표시할 예제만 준비한다. 보유 캐시, 폼 저장소, URL에는 쓰지 않는다.
const tourMsg = globalThis.YgoI18n?.text ?? String.raw;
const tourLabel = value => globalThis.YgoI18n?.label?.(value) ?? value;
const ONBOARDING_STEPS = {
    home: [
        [null,'홈 한눈에 보기','홈에서 카드를 검색하고 보유 수량을 확인하세요. 카드를 등록하거나 옮길 때는 ‘카드 관리’, 전체 목록을 볼 때는 ‘보유 현황’을 이용하세요.'],
        ['#search-wrapper','카드 검색','카드 이름이나 수록번호를 입력하고 추천 목록에서 카드를 선택하세요. 상세 화면에서 카드 스탯과 일러스트를 확인할 수 있습니다.','query'],
        ['@suggest','추천 목록에서 선택','‘푸른 눈’을 입력하면 이름이 일치하는 카드가 나타납니다. ‘푸른 눈의 백룡’을 선택해 상세 정보를 여세요.','suggest'],
        ['#home-auth-content .ui-stat-grid','보유 카드 요약','보유한 카드는 총 21장, 10종입니다. 수록번호가 같으면 여러 곳에 나눠 보관해도 한 종류로 셉니다.'],
        ['.app-navi-item--sidebar[data-mode="manage"]','카드 관리','카드를 등록하거나 다른 위치로 옮기고, 보유 목록에서 뺄 수 있습니다. ‘위치’ 탭에서는 보관함과 덱을 관리하세요.'],
        ['.app-navi-item--sidebar[data-mode="inventory"]','보유 현황','대시보드에서 보관 위치와 레어도별 분포를 확인하고, 목록에서 원하는 카드를 찾아보세요.'],
        ['#auth-capsule-btn','내 계정','닉네임을 바꾸거나 로그인할 계정을 연결할 수 있습니다. 보유 목록을 파일로 내려받을 수도 있습니다.'],
        ['#noti-btn','공지사항','종 모양 버튼에서 최근 공지와 전체 공지 목록을 확인하세요.'],
        ['#theme-toggle-btn','화면 테마','달 또는 해 아이콘으로 다크 모드와 라이트 모드를 전환합니다.'],
        ['#region-capsule','언어 설정','지구본 버튼에서 서비스의 표시 언어를 변경할 수 있습니다.']
    ],
    search: [
        [null,'검색 결과 한눈에 보기','검색 결과에서 카드를 선택하면 스탯과 일러스트, 보유 정보를 볼 수 있습니다. 결과가 많을 때는 필터로 원하는 카드를 찾아보세요.'],
        ['.catalog-search-toolbar','검색 필터','데스크톱에서는 ＋ 버튼으로 필터를 추가하세요. 모바일에서는 필터 목록을 좌우로 밀어 원하는 조건을 찾을 수 있습니다.'],
        ['.catalog-search-row','카드 선택','검색 결과에서 ‘푸른 눈의 백룡’을 선택하세요.'],
        ['.search-card__info','카드 스탯','속성, 종족, 레벨과 공격력·수비력을 확인하세요. 백룡의 공격력은 3000, 수비력은 2500입니다.','stats'],
        ['.search-art-toggle','일러스트 열기','카드 이름 옆의 그림 아이콘을 누르면 일러스트를 볼 수 있습니다.','stats'],
        ['.search-art-gallery','일러스트 확인','그림 아래에서 일러스트 번호와 발매 지역을 확인하세요. 카드 이름 옆의 문서 아이콘을 누르면 카드 정보로 돌아갑니다.','art'],
        ['.target-inventory-section .owned-card','수록번호별 보유 정보','같은 수록번호의 백룡 4장이 두 곳에 나뉘어 있습니다. ‘자세히’를 누르면 보관 위치별로 레어도와 수량을 확인할 수 있습니다.','owned']
    ],
    add: [
        [null,'카드 등록 한눈에 보기','보유 목록에 추가할 카드의 판본과 보관 위치, 수량을 입력하세요. 여러 카드를 한 번에 등록할 수 있습니다.'],
        ['@card','입력 카드','이곳에 카드 이름과 수록번호, 보관 위치, 수량을 입력하세요. 예시로 ‘푸른 눈의 백룡’ 2장을 입력해 두었습니다. 모바일에서는 카드를 눌러 편집할 수 있습니다.'],
        ['#manage-auto-loc-container','보관 위치 자동 입력','여기서 ‘컬렉션 바인더’를 선택하면 새 입력란에도 같은 위치가 자동으로 입력됩니다. 선택한 위치를 지우면 자동 입력이 해제됩니다.'],
        ['@new','입력란 추가','다른 카드도 함께 등록하려면 ‘입력란 추가’를 누르세요. 같은 카드를 같은 곳에 여러 장 보관할 때는 수량만 바꾸면 됩니다.'],
        ['@search','카드 검색','카드 이름이나 수록번호로 검색하세요. ‘푸른 눈’처럼 이름의 일부만 입력해도 추천 목록에서 ‘푸른 눈의 백룡’을 찾을 수 있습니다.','fields'],
        ['@no','수록번호 선택','실물 카드에 적힌 수록번호를 선택하세요. 이 카드의 번호는 GPC1-KR002입니다. 이름 대신 번호로 먼저 검색해도 됩니다.','fields'],
        ['@illust','일러스트 선택','실물 카드와 같은 그림을 고르세요. 일러스트가 하나뿐이면 자동으로 선택됩니다.','fields'],
        ['@rare','레어도 선택','실물 카드의 레어도를 선택하세요. 예시 카드의 레어도는 ‘패러렐(노멀)’입니다.','fields'],
        ['@loc','보관 위치 확인','미리 지정한 ‘컬렉션 바인더’가 입력되어 있습니다. 이 카드만 다른 곳에 보관하려면 여기서 위치를 바꾸세요.','fields'],
        ['@qty','등록 수량','수량을 눌러 이 위치에 몇 장을 추가할지 정하세요. 예시에서는 백룡 2장을 등록합니다.','fields'],
        ['@actions','입력 카드 복제와 삭제','같은 카드를 다른 곳에도 보관한다면 입력 카드를 복제한 뒤 위치와 수량을 바꾸세요. 휴지통을 눌러도 이미 등록한 카드는 삭제되지 않습니다.','copy'],
        ['@photo','사진 등록','카드 사진을 선택한 뒤 인식할 영역을 지정하세요. 앞서 입력한 카드는 그대로 남습니다.'],
        ['@lookup','사진 인식 결과','사진에서 인식한 카드가 맞는지 확인하세요. 다른 카드라면 후보를 다시 선택하거나 이름을 직접 입력하세요.','photo'],
        ['@pack','팩 검색','팩에 든 카드를 한꺼번에 등록하려면 팩 이름을 입력하고 추천 목록에서 원하는 팩을 고르세요.'],
        ['@lookup','수록 카드 확인','발매 지역과 수록 매수를 확인하고 ‘추가’를 누르면 이 팩에 수록된 카드가 입력 목록에 추가됩니다.','pack'],
        ['@deck','덱코드','뉴런 덱 코드를 입력하면 덱에 포함된 카드를 불러올 수 있습니다. 등록하기 전에 카드별 수량을 확인하세요.'],
        ['@lookup','덱 코드로 불러오기','검색 결과에 ‘푸른 눈 덱’이 표시됩니다. 덱 이름을 확인하고 ‘추가’를 누르세요.','deck'],
        ['#manage-primary-btn','등록하기','보관 위치와 수량을 확인하고 ‘등록’을 누르세요. 데스크톱에서는 Ctrl + Enter 또는 ⌘ + Enter로도 등록할 수 있습니다.'],
        ['@result','등록 결과','백룡 2장을 등록했습니다.','result']
    ],
    move: [
        [null,'카드 이동 한눈에 보기','카드를 다른 보관함이나 덱으로 옮길 때 사용합니다. 보관 위치만 달라지고 전체 보유 수량은 그대로입니다.'],
        ['@card','입력 카드','옮길 카드마다 입력란을 하나씩 사용하세요. 같은 판본을 여러 장 옮길 때는 수량만 바꾸면 됩니다. 모바일에서는 입력 카드를 눌러 편집창을 여세요.'],
        ['@search','이동할 카드 선택','카드 이름이나 수록번호로 검색하세요. 이번에는 ‘푸른 눈 덱’에 있는 백룡 3장 중 1장을 옮겨 보겠습니다.','fields'],
        ['@no','수록번호 확인','실물 카드의 수록번호가 GPC1-KR002인지 확인하세요. 같은 이름의 카드도 수록번호가 다를 수 있습니다.','fields'],
        ['@illust','일러스트 확인','이동할 카드와 같은 그림을 선택하세요. 일러스트가 하나뿐이면 자동으로 선택됩니다.','fields'],
        ['@rare','레어도 확인','실물 카드와 같은 레어도를 선택하세요. 예시에서는 ‘패러렐(노멀)’을 선택했습니다.','fields'],
        ['@loc','현재 보관 위치','같은 카드가 여러 곳에 있다면 어느 곳에서 꺼낼지 선택하세요. 여기서는 ‘푸른 눈 덱’을 선택했습니다.','fields'],
        ['@to','옮길 위치 선택','카드를 옮겨 둘 위치를 선택하세요. 여기서는 ‘컬렉션 바인더’로 옮깁니다.','fields'],
        ['@qty','이동 수량','‘푸른 눈 덱’에 있는 백룡 3장 중 몇 장을 옮길지 정하세요. 여기서는 1장만 옮깁니다.','fields'],
        ['#manage-primary-btn','이동하기','위치와 수량을 확인한 뒤 ‘이동’을 누르세요. 모바일에서는 먼저 편집창을 닫으세요.'],
        ['@result','이동 결과','백룡 1장을 옮겼습니다. 전체 보유 수량은 그대로입니다.','result']
    ],
    discard: [
        [null,'카드 제거 한눈에 보기','더 이상 갖고 있지 않은 카드를 보유 목록에서 뺄 수 있습니다. 어느 위치에서 몇 장을 뺄지 선택하세요.'],
        ['@card','입력 카드','보유 목록에서 뺄 카드마다 입력란을 하나씩 사용하세요. 같은 판본을 여러 장 뺄 때는 수량만 바꾸면 됩니다. 모바일에서는 입력 카드를 눌러 편집창을 여세요.'],
        ['@search','제거할 카드 선택','카드 이름이나 수록번호로 검색한 뒤 보유 목록에서 뺄 카드를 선택하세요.','fields'],
        ['@no','수록번호 확인','실물 카드의 수록번호가 GPC1-KR002인지 확인하세요. 같은 이름의 카드도 수록번호가 다를 수 있습니다.','fields'],
        ['@illust','일러스트 확인','제거할 카드와 같은 그림을 선택하세요. 일러스트가 하나뿐이면 자동으로 선택됩니다.','fields'],
        ['@rare','레어도 확인','실물 카드와 같은 레어도를 선택하세요. 예시에서는 ‘패러렐(노멀)’을 선택했습니다.','fields'],
        ['@loc','보관 위치 선택','‘푸른 눈 덱’에서 백룡을 제거하는 예시입니다. ‘컬렉션 바인더’에 있는 백룡은 그대로 남습니다.','fields'],
        ['@qty','제거 수량','보유 목록에서 뺄 장수를 정하세요. 여기서는 3장 중 1장만 뺍니다.','fields'],
        ['#manage-primary-btn','제거하기','위치와 수량을 확인한 뒤 ‘제거’를 누르세요. 모바일에서는 먼저 편집창을 닫으세요.'],
        ['@result','제거 결과','‘푸른 눈 덱’에서 백룡 1장을 제거했습니다.','result']
    ],
    location: [
        [null,'보관 위치 한눈에 보기','보관함과 덱별로 카드 수량을 확인하고, 위치를 열어 카드를 옮기거나 정리할 수 있습니다.'],
        ['#add-location','보관 위치 추가','새 보관함이나 덱을 만들려면 ‘추가’를 누르세요.'],
        ['@editor','위치 이름 입력','새 보관 위치의 이름을 입력하고 ‘추가’를 누르세요. 보관함과 덱은 위치를 수정할 때도 바꿀 수 있습니다.','create'],
        ['#manage-location-list .manage-location-card','위치별 카드 확인','‘컬렉션 바인더’ 옆의 10장은 이곳에 보관한 카드의 총수량입니다. 위치를 누르면 카드 목록이 열립니다.'],
        ['#location-detail .location-summary','보관 위치 상세','이곳에는 서로 다른 카드 10종이 한 장씩 있습니다. 아래 목록에서 카드별 수록번호와 수량을 확인하세요.','detail'],
        ['#stock-rows .owned-card__toggle','수록번호 확인','‘푸른 눈의 백룡’ 옆의 ‘자세히’를 누르면 수록번호와 레어도별 수량이 표시됩니다.','detail'],
        ['#stock-rows .stock-printing button','판본별 카드 관리','‘패러렐(노멀) • 1장’ 버튼을 누르면 해당 판본만 다른 위치로 옮기거나 보유 목록에서 뺄 수 있습니다.','printing'],
        ['#stock-popup','일러스트별 수량','먼저 ‘목록’에서 일러스트와 수량을 확인하세요. 바인더에는 한글판 3rd 백룡이 1장 있습니다.','stock-list'],
        ['#stock-popup','카드 옮기기','‘이동’을 선택하고 목적지와 수량을 지정하세요. 이대로 옮기면 ‘푸른 눈 덱’의 백룡이 3장에서 4장으로 늘어납니다.','stock-move'],
        ['#stock-popup','카드 제거','옮기지 않고 보유 목록에서 빼려면 ‘제거’를 선택하세요. 바인더에서 1장을 빼도 덱의 3장은 그대로입니다.','stock-delete'],
        ['#location-more','위치 관리 메뉴','위치 이름 옆의 ‘더보기’를 누르면 수정, 일괄 이동, 위치 삭제 메뉴가 열립니다.','detail'],
        ['[data-location-action="edit"]','위치 수정','‘수정’을 선택하면 이름과 유형을 바꿀 수 있습니다.','menu'],
        ['@editor','이름과 유형 변경','새 이름을 입력하고 보관함이나 덱을 선택하세요. 기존 위치의 이름을 입력하면 두 위치를 통합할 수 있습니다.','edit'],
        ['@editor','위치 통합','‘푸른 눈 덱’과 같은 이름을 입력한 예시입니다. 한 번 더 확인하면 카드가 모두 덱으로 옮겨지고 기존 바인더는 사라집니다.','merge'],
        ['[data-location-action="move"]','일괄 이동','바인더를 남겨 두고 카드만 모두 옮기려면 ‘일괄 이동’을 선택하세요.','menu'],
        ['@editor','이동 후 수량 확인','‘푸른 눈 덱’을 선택하면 이동 후의 카드 종류와 총 매수가 표시됩니다. 10장을 옮기면 덱에는 총 15장이 됩니다.','bulk'],
        ['[data-location-action="delete"]','위치 삭제','위치를 없애려면 ‘위치 삭제’를 선택하세요. 카드를 남기려면 먼저 다른 위치로 옮기세요.','menu'],
        ['#location-actions','삭제 전 확인','카드를 옮기지 않은 상태입니다. ‘삭제’를 누르면 바인더와 카드 10장의 보유 기록이 함께 삭제되며 복구할 수 없습니다.','delete']
    ],
    inventory: [
        [null,'보유 현황 한눈에 보기','대시보드에서 보유 수량과 분포를 살펴보세요. ‘목록’에서는 카드를 정렬하거나 원하는 조건으로 필터링할 수 있습니다.'],
        ['#form-inventory-dashboard .ui-stat-grid','대시보드','보유한 카드 21장은 총 10종입니다. 같은 수록번호의 백룡 4장은 두 곳에 나눠 보관해도 한 종류로 셉니다.'],
        ['#inv-location-stats','보관 위치별 카드 종류','‘컬렉션 바인더’에는 10종, ‘푸른 눈 덱’에는 3종이 있습니다. 위치별로 몇 장씩 있는지는 ‘위치 관리’에서 확인하세요.'],
        ['#inv-rarity-stats','레어도별 수량','레어도별로 총 몇 장을 갖고 있는지 보여 줍니다. ‘더보기’를 누르면 전체 레어도를 볼 수 있습니다.'],
        ['label[for="inv-mode-list"]','보유 목록','‘목록’ 탭에서 카드별 수록번호와 보관 위치, 수량을 확인하세요.','list'],
        ['@rows','위치별 수량','같은 판본도 보관 위치가 다르면 따로 표시됩니다. 백룡은 ‘컬렉션 바인더’에 1장, ‘푸른 눈 덱’에 3장이 있습니다.','list'],
        ['.inventory-table th','목록 정렬','데스크톱에서는 열 제목을 누르세요. 모바일에서는 열 제목을 누른 뒤 정렬 버튼을 선택하세요. 지금은 카드 이름을 내림차순으로 정렬한 상태입니다.','sorted'],
        ['.inventory-table th','필터 열기','데스크톱에서는 카드 이름에 마우스를 올리고 필터 아이콘을 누르세요. 모바일에서는 열 제목을 누르세요.','sorted'],
        ['@filter','카드 이름 선택','목록에서 ‘푸른 눈의 백룡’만 선택하고 ‘적용’을 누르세요. 정렬 버튼으로 순서도 바꿀 수 있습니다.','filter'],
        ['.inventory-table th','필터 적용','선택한 ‘푸른 눈의 백룡’만 남았습니다. 같은 카드도 보관 위치별로 나뉘어 표시됩니다.','filtered']
    ]
};

// 체험 페이지와 같은 초기 세션에서 표시용 값만 꺼낸다. 사용 중인 계정과 체험 세션에는 접근하지 않는다.
function onboardingExample({items, locations}) {
    const rows = items.map(item => [item.name, item.number, item.rarity, item.quantity,
        item.locationName, IllustrationImages.label(item.sourceCiid) || '기본', item.cid, item.id, item.printingId, item.variantId, item.locationId]);
    const total = rows.reduce((sum,row) => sum + row[3], 0);
    const kinds = entries => new Set(entries.map(row => row[8])).size;
    const places = locations.map(place => {
        const entries = rows.filter(row => row[10] === place.id);
        return {...place, entries, kinds:kinds(entries), amount:entries.reduce((sum,row)=>sum+row[3],0)};
    });
    const rarity = new Map();
    for (const row of rows) rarity.set(row[2], (rarity.get(row[2]) || 0) + row[3]);
    return {rows, total, kinds:kinds(rows), places, rarities:[...rarity]};
}

// 원본 노드를 보관해 작성값, 이벤트, 선택 상태를 그대로 복원한다.
function mountOnboardingPage(page, undo, example) {
    const find = selector => document.querySelector(selector);
    const mobile = getActiveViewMode() === 'mobile-card';
    const {rows, total, kinds, places, rarities} = example;
    const [binder, deck] = places;
    const blueEyes = rows.filter(row => row[6] === '4007');
    const replace = (selector, deep = true) => {
        const original = find(selector);
        const demo = original.cloneNode(deep);
        demo.inert = true;
        demo.dataset.onboardingSample = '';
        const scroll = [original, ...original.querySelectorAll('*')].filter(n => n.scrollLeft || n.scrollTop)
            .map(n => [n,n.scrollLeft,n.scrollTop]);
        original.replaceWith(demo);
        undo.push(() => {
            demo.replaceWith(original);
            for (const [node,x,y] of scroll) node.scrollTo(x,y);
        });
        return demo;
    };
    function panel(selector) {
        const box = replace(selector);
        box.classList.remove('ui-overlay--sheet','ui-overlay--popup');
        box.classList.add('onboarding-panel','active', ...(mobile
            ? ['ui-overlay--sheet','shape-rounded-lg','shadow-mobile-sheet']
            : ['ui-overlay--popup','shape-rounded003','shadow-large']));
        box.style.cssText = '';
        return box;
    }
    function syncFieldLabels(box) {
        for (const label of box.querySelectorAll('.desktop-field-display > span')) {
            const input = label.parentNode.parentNode.querySelector('input');
            if (input) label.textContent = input.value && input.dataset.field === 'qty' ? 'x' + input.value : input.value || input.placeholder;
        }
        for (const label of box.querySelectorAll('.card-info-field-value, .sheet-field-button')) {
            const field = label.previousElementSibling;
            label.textContent = field.value && field.dataset.field === 'qty' ? 'x' + field.value : field.value || field.placeholder;
        }
    }
    function owned(container, items, byLocation = false) {
        const view = OwnedCards.render(items,container,byLocation ? {openStock() {}, animate:false} : {animate:false,loadIllustration:()=>artwork});
        undo.push(() => OwnedCards.dispose(container));
        return [...view.entries.values()][0];
    }
    const source = example.card?.artworks[0].sources[0];
    const artwork = source && {status:'loaded', url:'/api/v2/artwork-sources/'+source.id+'.webp'};
    function enable(button) {
        button.disabled = false;
        button.classList.remove('color-disabled','ui-control--disabled');
    }
    if (page === 'location') {
        const stage = replace('#location-stage');
        stage.classList.remove('sliding');
        stage.style.height = '';
        const overview = find('#location-overview'), detail = find('#location-detail');
        const footer = replace('#manage-common-footer');
        find('#manage-location-login').hidden = true;
        find('#add-location').hidden = false;
        enable(find('#add-location'));
        const list = find('#manage-location-list');
        list.replaceChildren();
        find('#manage-location-status').hidden = true;
        for (const {name,amount,isDeck} of places) {
            const item = find('#manage-location-card').content.firstElementChild.cloneNode(true);
            item.querySelector('h3').textContent = name;
            item.querySelector('.location-kind').textContent = isDeck ? tourMsg`덱` : tourMsg`보관함`;
            item.querySelector('strong').textContent = YgoI18n.quantity(amount);
            const icon = item.querySelector('i');
            icon.dataset.symbol = '채움';
            icon.textContent = isDeck ? 'playing_cards' : 'package_2';
            icon.toggleAttribute('data-rotated',isDeck);
            list.append(item);
        }
        find('#detail-title').textContent = binder.name;
        find('#detail-kind').textContent = tourMsg`보관함`;
        for (const button of detail.querySelectorAll('[data-kind]')) {
            const selected = button.dataset.kind === 'storage';
            button.setAttribute('aria-pressed',String(selected));
            button.classList.toggle('color-text-000',selected);
            button.classList.toggle('color-text-002',!selected);
            button.querySelector('i').classList.toggle('color-text-theme',selected);
        }
        find('#detail-types').textContent = YgoI18n.quantity(binder.kinds);
        find('#detail-count').textContent = YgoI18n.quantity(binder.amount);
        find('#stock-empty').hidden = true;
        const stock = find('#stock-rows');
        stock.hidden = false;
        const first = owned(stock,binder.entries,true);
        const menu = panel('#location-actions');
        const popup = panel('#stock-popup');
        popup.classList.remove('stock-fixed-art');
        if (!mobile) popup.querySelector('.stock-desktop').append(find('#stock-footer'));
        find('#stock-art-input').disabled = true;
        find('#stock-art-input').parentElement.classList.add('single-option');
        find('#stock-sheet-illust').parentElement.classList.add('single-option');
        const gallery = find('#stock-artworks');
        const item = document.createElement('li');
        const edition = IllustrationImages.editionLabel(source);
        IllustrationPicker.appendArtwork(item,edition,blueEyes[0][3],artwork);
        gallery.replaceChildren(item);
        find('#stock-sheet-illust').parentElement.querySelector('i').hidden = true;
        for (const [id,value] of Object.entries({'stock-sheet-illust':edition,'stock-art-input':edition,
            'stock-sheet-to':deck.name,'stock-target-input':deck.name,'stock-qty':1,'stock-sheet-qty':1})) {
            find('#'+id).value = value;
        }
        syncFieldLabels(popup);
        enable(find('#stock-confirm'));
        enable(find('[data-location-action="move"]'));
        menu.querySelector('.ui-overlay__body').classList.toggle('location-action-tiles',mobile);
        function showStock(phase) {
            popup.hidden = !phase?.startsWith('stock-');
            if (popup.hidden) return;
            for (const button of popup.querySelectorAll('#stock-actions button')) {
                enable(button);
                const active = phase === button.id;
                button.setAttribute('aria-pressed',String(active));
                button.classList.toggle('color-text-theme',active);
                button.classList.toggle('color-text-001',!active);
            }
            const moving = phase === 'stock-move';
            gallery.hidden = phase !== 'stock-list';
            find('#stock-form').hidden = find('#stock-footer').hidden = !gallery.hidden;
            const destination = find('#stock-destination');
            destination.disabled = destination.parentElement.hidden = !moving;
            find('#stock-sheet-to').closest('.sheet-form-field').hidden = !moving;
            find('#stock-confirm span').textContent = moving ? tourMsg`이동` : tourMsg`제거`;
            find('#stock-confirm').classList.toggle('color-theme',moving);
            find('#stock-confirm').classList.toggle('color-danger',!moving);
        }

        const dialog = replace('#manage-location-dialog');
        dialog.classList.add('onboarding-panel','onboarding-center');
        const sheet = panel('#location-edit-sheet');
        const preview = replace('#location-move-preview');
        const header = detail.querySelector('.detail-header');
        const summary = detail.querySelector('.location-summary');
        const template = dialog.querySelector('form');
        template.remove();
        const previewHome = document.createComment(tourMsg`위치 미리보기`);
        preview.after(previewHome);
        undo.push(()=>previewHome.replaceWith(preview));
        let form;
        function showEditor(phase) {
            previewHome.before(preview);
            form?.remove();
            const create = phase === 'create', remove = phase === 'delete', bulk = phase === 'bulk';
            const merge = phase === 'merge', edit = phase === 'edit' || merge;
            const inline = !mobile && (edit || bulk);
            const active = create || edit || bulk;
            menu.hidden = !remove && phase !== 'menu';
            menu.dataset.overlaySize = remove ? 'small' : 'compact';
            menu.querySelector('.ui-overlay__body').hidden = remove;
            find('#location-actions-title').textContent = remove ? tourMsg`위치 삭제` : binder.name;
            sheet.hidden = !(mobile && active);
            dialog.open = !mobile && create;
            dialog.hidden = !dialog.open;
            header.classList.toggle('is-editing',inline && edit);
            header.classList.toggle('is-moving',inline && bulk);
            summary.classList.toggle('is-editing',inline && edit);
            find('#location-more').hidden = inline;
            summary.hidden = inline && bulk;
            find('#location-move-arrow').hidden = !summary.hidden;
            preview.hidden = !bulk;
            if (!active && !remove) return;
            form = template.cloneNode(true);
            const host = remove ? menu : mobile ? sheet : create ? dialog : header;
            host.append(form);
            const title = create ? tourMsg`추가하기` : bulk ? tourMsg`일괄 이동` : tourMsg`위치 수정`;
            find('#manage-location-dialog-title').textContent = title;
            find('#location-edit-title').textContent = title;
            const actions = form.querySelector('.manage-location-dialog__actions');
            const field = find('#manage-location-name-field'), name = find('#manage-location-name');
            const confirm = find('#confirm-location'), cancel = find('#cancel-location');
            const error = find('#manage-location-error'), description = find('#manage-location-dialog-description');
            field.hidden = remove || merge;
            field.querySelector('label').textContent = bulk ? tourMsg`이동할 위치` : tourMsg`위치 이름`;
            name.value = bulk || merge ? deck.name : create ? tourMsg`새 바인더` : binder.name;
            name.disabled = false;
            syncFieldLabels(field);
            description.hidden = !remove;
            description.textContent = tourMsg`‘${binder.name}’ 위치와 보유 기록(${YgoI18n.quantity(binder.amount)})을 삭제합니다. 삭제한 기록은 복구할 수 없습니다.`;
            error.hidden = !merge;
            error.textContent = merge ? tourMsg`${deck.name}에 통합됩니다.\n확인을 한 번 더 누르세요.` : '';
            enable(confirm);
            confirm.textContent = remove ? tourMsg`삭제` : create ? tourMsg`추가` : bulk ? tourMsg`일괄 이동` : merge ? tourMsg`통합 확인` : tourMsg`완료`;
            cancel.textContent = tourMsg`취소`;
            confirm.classList.toggle('color-theme',!remove && !inline);
            confirm.classList.toggle('color-danger',remove);
            actions.classList.toggle('ui-overlay__footer',!inline);
            if (remove) return;
            if (bulk) {
                find('#move-from-kind').textContent = tourMsg`보관함`;
                find('#move-to-kind').hidden = preview.querySelector('.location-move-arrow').hidden = false;
                find('#move-to-kind').textContent = tourMsg`덱`;
                const types = new Set([...binder.entries,...deck.entries].map(row=>row[6])).size;
                find('#move-types').textContent = YgoI18n.quantity(types)+' (+'+(types-deck.kinds)+')';
                find('#move-amount').textContent = YgoI18n.quantity(deck.amount+binder.amount)+' (+'+binder.amount+')';
            }
            if (mobile) {
                sheet.classList.toggle('is-moving',bulk);
                const fields = document.createElement('div');
                fields.className = 'ui-overlay__body card-info-fields';
                const box = document.createElement('div');
                box.className = 'custom-select-wrapper sheet-input-box border-basic shape-rounded002 color-text-000 no-arrow';
                field.className = 'sheet-form-field';
                name.className = 'custom-input browser-default';
                name.replaceWith(box);
                box.append(name);
                const kinds = find('#kind-options').cloneNode(true);
                kinds.removeAttribute('id');
                kinds.classList.add('color-surface-000','shape-rounded002');
                kinds.hidden = merge;
                fields.append(field,bulk ? preview : kinds,error);
                actions.before(fields);
                return sheet;
            }
            if (create) return dialog;
            name.classList.add('shape-capsule');
            name.classList.remove('shape-rounded002');
            confirm.classList.add('color-text-theme');
            for (const button of [cancel,confirm]) {
                button.classList.add('manage-location-button','ui-button--text','shape-capsule');
                const icon = document.createElement('i');
                icon.className = 'material-icons';
                icon.textContent = button === cancel ? 'close' : 'check';
                button.replaceChildren(icon);
            }
            if (bulk) summary.after(preview);
            return [header,bulk ? preview : summary];
        }
        return phase => {
            overview.hidden = footer.hidden = Boolean(phase && phase !== 'create');
            detail.hidden = !overview.hidden;
            const editor = showEditor(phase);
            showStock(phase);
            if (first.open !== (phase === 'printing' || !popup.hidden)) first.button.click();
            find('#location-more').setAttribute('aria-expanded',String(!menu.hidden));
            stock.querySelector('.stock-printing button')?.setAttribute('aria-expanded',String(!popup.hidden));
            return editor;
        };
    }
    function registrationExamples() {
        const kinds = ['photo','pack','deck'];
        const shell = mobile ? replace('#registration-lookup-sheet') : replace('.desktop-cards-wrapper .manage-registration-add');
        const viewport = shell.querySelector(mobile ? '.ui-overlay__panel' : '.manage-registration-inline__viewport');
        if (mobile) {
            viewport.classList.add('onboarding-panel','active');
            viewport.style.cssText = '';
            viewport.querySelectorAll(':scope > :not(header)').forEach(node=>node.remove());
            shell.querySelector('.ui-overlay__backdrop').hidden = true;
        } else {
            viewport.replaceChildren();
            shell.style.height = '';
        }
        return phase => {
            viewport.querySelector('[data-registration-pane]')?.remove();
            const index = kinds.indexOf(phase);
            if (mobile) {
                shell.hidden = viewport.hidden = index < 0;
                shell.classList.toggle('active',index >= 0);
                find('#registration-lookup-title').textContent = [tourMsg`사진 등록`,tourMsg`팩 검색`,tourMsg`덱코드`][index] || '';
            } else {
                shell.classList.toggle('is-expanded',index >= 0);
                viewport.parentElement.classList.toggle('color-surface-002',index >= 0);
                viewport.classList.toggle('color-surface-001',index >= 0);
                shell.querySelectorAll('.manage-registration-options button').forEach((button,i)=>
                    button.setAttribute('aria-expanded',String(index === i)));
            }
            if (index < 0) return;
            const pane = mobile ? document.createElement('div') :
                find('#manage-registration-inline-template').content.firstElementChild.cloneNode(true);
            pane.dataset.registrationPane = phase;
            viewport.append(pane);
            const content = mobile ? pane : pane.firstElementChild;
            if (phase === 'photo') {
                content.classList.add('photo-card-ui','onboarding-candidates');
                content.innerHTML = '<div class="photo-candidate-content"><div class="photo-candidate-heading">' + tourMsg`카드 후보` + '</div><div class="photo-editor-content"></div></div><footer class="ui-overlay__footer"><button class="ui-button color-theme shape-capsule">' + tourMsg`추가` + '</button></footer>';
                for (const [i,row] of binder.entries.slice(0,2).entries()) {
                    const candidate = document.createElement('div');
                    candidate.className = 'photo-candidate-row';
                    candidate.innerHTML = '<button class="photo-candidate"><span class="photo-candidate-image"></span><strong class="photo-ui-candidate-name"></strong></button>';
                    candidate.firstElementChild.classList.toggle('selected',i===0);
                    candidate.querySelector('strong').textContent = row[0];
                    const image = new Image();
                    image.alt = '';
                    const url = '/api/v2/artwork-sources/'+example.cards.find(c=>c.cid===row[6]).artworks[0].sources[0].id+'.webp';
                    if (globalThis.ArtworkAccess) globalThis.ArtworkAccess.assign(image, url);
                    else image.src = url;
                    candidate.querySelector('span').append(image);
                    content.querySelector('.photo-editor-content').append(candidate);
                }
            } else {
                const fields = find('#registration-lookup-controls').content.cloneNode(true);
                globalThis.YgoI18n?.bindMarkup?.(fields)();
                content.append(fields);
                const form = content.querySelector('[data-registration-lookup="'+phase+'"]');
                content.querySelectorAll('form').forEach(node=>{if(node!==form)node.remove();});
                form.hidden = false;
                const input = form.querySelector('input');
                if (!mobile) input.id += '-inline';
                const printing = example.card.printings[0];
                input.value = phase === 'pack' ? printing.packName : 'DEMO01';
                for (const button of content.querySelectorAll('button')) enable(button);
                if (phase === 'pack') {
                    const detail = content.querySelector('.registration-lookup__pack-detail');
                    detail.hidden = detail.parentElement.hidden = false;
                    detail.querySelector('dd').textContent = tourMsg`한국`;
                    detail.querySelector('dd:last-child span:last-child').textContent = YgoI18n.quantity(printing.reportedCardCount);
                    if (mobile) {
                        input.hidden = true;
                        const trigger = form.querySelector('[data-pack-trigger]') || form.querySelector('.registration-lookup__pack-trigger');
                        trigger.hidden = false;
                        trigger.textContent = input.value;
                    }
                } else content.querySelector('.registration-lookup__status').textContent = deck.name;
            }
            return mobile ? viewport : pane;
        };
    }
    if (['add','move','discard'].includes(page)) {
        const list = replace(getOnboardingTarget('container'),false);
        const sheet = mobile ? panel('#mobile-entry-bottom-sheet') : null;
        const data = {name:blueEyes[0][0],cardNo:blueEyes[0][1],rarity:blueEyes[0][2],illustration:blueEyes[0][5],
            loc:page==='add'?binder.name:deck.name,to:page==='add'?deck.name:binder.name,qty:page==='add'?2:1};
        if (page === 'add') {
            const auto = replace('#manage-auto-loc-container');
            find('#auto-location-input').value = data.loc;
            syncFieldLabels(auto);
            find('#wrap-auto-loc').classList.add('has-value','active-highlight');
            const trigger = find('#auto-location-trigger');
            if (trigger) updateMobileAutoLocationButton(find('#auto-location-input'),trigger);
        }
        for (let i=0;i<(page==='add'?2:1);i++) {
            const sample = i ? {...data,loc:data.to,qty:1} : data;
            list.insertAdjacentHTML('beforeend',mobile ? getMobileCardHtml(i,i+1,sample) : getDesktopCardHtml(page,i,i+1));
            const card = list.lastElementChild;
            for (const [key,value] of Object.entries({name:sample.name,no:sample.cardNo,illust:sample.illustration,
                rare:sample.rarity,loc:sample.loc,to:sample.to,qty:sample.qty})) {
                const input = card.querySelector('[data-field="'+key+'"]');
                if (!input) continue;
                input.value = value;
                if (input.matches('button')) bindDesktopCardChoice(input);
                else if (!mobile) bindDesktopFieldDisplay(input);
                input.closest('.custom-select-wrapper')?.classList.remove('no-option');
            }
        }
        const card = list.firstElementChild;
        const result = replace('#'+page+'-result-modal');
        result.classList.add('onboarding-panel','onboarding-center','open');
        result.style.cssText = '';
        AppManagementResults.render(result,[{...data,currentLoc:data.loc,targetLoc:data.to,processedQty:example.result.quantity,status:'success'}],{
            formatIllustration:IllustrationImages.label,formatRarity:getLocalizedRarity
        });
        AppManagementResults.setView(result,'summary');
        const lookupView = page === 'add' ? registrationExamples() : null;
        if (sheet) {
            find('#sheet-card-progress').textContent = '1 / 1';
            find('#sheet-prev-btn').disabled = true;
            find('#sheet-prev-btn').classList.add('disabled');
            find('#sheet-next-btn i').textContent = 'add';
            find('#sheet-next-btn').setAttribute('aria-label',tourMsg`입력란 추가`);
            const fields = card.querySelector('.mobile-card-fields');
            fields.hidden = false;
            find('#sheet-fields-container').replaceChildren(fields);
            syncFieldLabels(sheet);
        }
        return (phase,target) => {
            if (sheet) sheet.hidden = phase !== 'fields';
            result.hidden = phase !== 'result';
            const lookupPanel = lookupView?.(phase);
            if (page==='add') {
                const copied = phase === 'copy';
                list.lastElementChild.hidden = !copied;
                card.querySelector('.btn-card-action.delete')?.classList.toggle('ui-control--disabled',!copied);
                card.querySelector('.btn-card-action.delete')?.classList.toggle('color-disabled',!copied);
            }
            if (!result.hidden) return result;
            if (target === '@lookup') return lookupPanel;
            if (target === '@new') return list.parentElement.querySelector('.manage-add-row-label').closest('button');
            if (target === '@card') return card;
            if (target === '@actions') return card.querySelector('.card-actions');
            const lookup = ['@photo','@pack','@deck'].indexOf(target);
            if (lookup >= 0) return list.parentElement.querySelectorAll('.manage-registration-options button')[lookup];
            if (target === '@search') {
                const fields = sheet || card;
                return ['name','no'].map(key => fields.querySelector('[data-field="'+key+'"]')
                    .closest(mobile ? '.sheet-form-field' : '.custom-select-wrapper'));
            }
            if (target?.startsWith('@')) {
                const input = (sheet || card).querySelector('[data-field="'+target.slice(1)+'"]');
                return input.closest('.sheet-form-field,.custom-select-wrapper,.desktop-qty-wrapper') || input;
            }
        };
    }
    if (page === 'inventory') {
        replace('#inventory-mode-forms');
        replace('#app-page-inventory .ui-segment');
        find('#inv-total-cards').textContent = YgoI18n.quantity(total);
        find('#inv-kind-cards').textContent = YgoI18n.quantity(kinds);
        renderDashboardStatList('inv-location-stats',places.map(p=>[p.name,p.kinds]));
        renderDashboardStatList('inv-rarity-stats',[...rarities].sort(([a],[b])=>compareRarity(b,a)));
        find('#grid-status-area').hidden = true;
        const grid = {allData:rows, displayLimit:rows.length};
        const filter = panel(mobile ? '#mobile-grid-filter-sheet' : '#inventory-filter-popup');
        filter.replaceChildren();
        const header = document.createElement('header');
        header.className = 'ui-overlay__header';
        header.innerHTML = '<h2 class="color-text-000">' + tourMsg`카드 이름` + '</h2><div class="ui-overlay__header"><button class="ui-button ui-button--text color-text-001"><i class="material-icons">refresh</i></button><button class="ui-button ui-button--text color-text-001"><i class="material-icons">close</i></button></div>';
        header.lastElementChild.prepend(FilterEditor.sortButton('desc',()=>{}));
        const body = document.createElement('div');
        body.className = 'ui-overlay__body';
        body.innerHTML = '<div class="catalog-filter-editor__body"></div>';
        const footer = document.createElement('footer');
        footer.className = 'ui-overlay__footer';
        footer.innerHTML = '<button class="ui-button color-theme shape-capsule">' + tourMsg`적용` + '</button>';
        filter.append(header,body,footer);
        const options = binder.entries.map(([name])=>({label:name,value:name}));
        FilterEditor.render({form:body.firstElementChild,key:'name',definition:{label:tourMsg`카드 이름`,options},
            drafts:{name:[blueEyes[0][0]]},mobile,scope:'inventory',sort:'desc',errorId:filter.id});
        return (phase,target) => {
            filter.hidden = phase !== 'filter';
            const list = Boolean(phase);
            find(list?'#inv-mode-list':'#inv-mode-dashboard').checked = true;
            setModePanelActive(find('#form-inventory-dashboard'),!list);
            setModePanelActive(find('#form-inventory-list'),list);
            grid.sort = {colIndex:0, dir:['sorted','filter','filtered'].includes(phase) ? 'desc' : ''};
            grid.filters = phase==='filtered' ? {0:new Set([blueEyes[0][0]])} : {};
            applyGridFiltersAndSort(grid);
            updateGridHeaderUI(grid);
            renderInventoryBatch(true,grid);
            if (target === '@rows') return [...find('#inventory-grid-body').rows].slice(0,2);
            if (!filter.hidden) return filter;
        };
    }
    if (page === 'home') {
        if (!UserStore.user) {
            replace('#home-auth-section');
            find('#home-unauth-content').hidden = true;
            find('#home-auth-content').hidden = false;
        } else replace('#home-auth-content .ui-stat-grid');
        find('#total-cards').textContent = String(total);
        find('#kind-cards').textContent = String(kinds);
        const input = replace('#card-search');
        input.value = tourMsg`푸른 눈`;
        let wrapper, dropdown, mobileSearch;
        return (phase,target) => {
            if (phase === 'suggest' && !dropdown) {
                if (mobile) {
                    mobileSearch = replace('#mobile-search-overlay');
                    mobileSearch.classList.add('active','onboarding-panel');
                    find('#mobile-card-search').value = input.value;
                    dropdown = find('#mobile-custom-dropdown');
                } else {
                    wrapper = replace('#search-wrapper');
                    dropdown = find('#custom-dropdown');
                }
                const option = document.createElement('li');
                option.className = 'text-suggest color-type004';
                option.innerHTML = '<span class="color-text-theme"><span class="text-match color-text-000">' + tourMsg`푸른 눈` + '</span>' + tourMsg`의 백룡` + '</span>';
                dropdown.replaceChildren(option);
            }
            if (dropdown) {
                const open = phase === 'suggest';
                if (mobileSearch) mobileSearch.hidden = !open;
                dropdown.hidden = !open;
                dropdown.classList.toggle('active',open);
                wrapper?.classList.toggle('active',open);
                wrapper?.style.setProperty('--dropdown-height',open ? dropdown.scrollHeight+'px' : '0px');
                if (open) return [mobile ? mobileSearch.querySelector('.mobile-search__toolbar') : wrapper,dropdown.firstElementChild];
            }
            if (mobile && target==='#search-wrapper') return find('.app-navi-item--mobile[data-mode="search"]');
            if (mobile && target?.startsWith('.app-navi-item--sidebar')) return find(target.replace('--sidebar','--mobile'));
        };
    }
    if (page === 'search') {
        // 진행 중인 검색의 원래 결과 영역은 그대로 유지한다.
        const original = find('#result-area');
        const mount = document.createElement('section');
        mount.className = 'search-results';
        mount.inert = true;
        original.after(mount);
        original.classList.add('onboarding-original');
        undo.push(()=>{ mount.remove(); original.classList.remove('onboarding-original'); });
        const query = tourMsg`푸른 눈`;
        replace('#card-search').value = query;
        const state = {query, items:binder.entries.filter(row=>row[0].includes(query))
            .map(r=>({name:r[0],number:r[1],cid:r[6]}))};
        ensureCatalogFilterState(state);
        const view = buildCatalogView(state,mount);
        view.total.textContent = tourMsg`총 ${state.items.length}장`;
        view.sizeLabel.textContent = tourMsg`20개씩 보기`;
        view.pager.hidden = view.empty.hidden = true;
        updateCatalogChips(state,view);
        updateCatalogRows(state,view,state.items,rows);
        const detail = document.createElement('article');
        detail.className = 'search-card color-surface-001 shape-rounded002 shadow-medium';
        detail.innerHTML = '<header class="search-card__name"><h2 class="search-card__title color-text-000"></h2></header><div class="search-card__info border-basic shape-rounded002"><table class="search-card__table search-card__table--monster color-text-000"></table></div>';
        detail.querySelector('h2').textContent = example.card.name;
        const table = detail.querySelector('table');
        for (const stats of [[[tourMsg`속성`,tourMsg`빛`],[tourMsg`종족`,tourMsg`드래곤족`],[tourMsg`레벨`,'★ 8']],
            [[tourMsg`공격력`,'3000'],[tourMsg`수비력`,'2500'],[tourMsg`펜듈럼`,'-']]]) {
            const row = table.insertRow();
            for (const [label,value] of stats) {
                const th = document.createElement('th');
                th.className = 'search-card__label color-surface-002 color-text-000 border-basic';
                th.textContent = label;
                row.append(th);
                const td = row.insertCell();
                td.className = 'search-card__value color-surface-001 color-text-001 border-basic';
                td.textContent = value;
            }
        }
        mount.append(detail);
        SearchIllustrations.mount(detail,example.card.cid,null,{...artwork,ciid:source.ciid});
        const info = document.createElement('section');
        info.className = 'target-inventory-section';
        mount.append(info);
        const entry = owned(info,blueEyes);
        return (phase,target) => {
            info.hidden = phase !== 'owned';
            detail.hidden = !phase;
            view.root.hidden = Boolean(phase);
            const toggle = detail.querySelector('.search-art-toggle');
            if ((phase === 'art') !== (toggle.getAttribute('aria-pressed') === 'true')) toggle.click();
            if (entry.open !== !info.hidden) entry.button.click();
            if (target) return mount.querySelector(target);
        };
    }
    return () => {};
}

/* ─── 온보딩 매니저 ─── */
const OnboardingManager = (() => {
    const STORAGE_KEY = 'ygo_onboarding_done';
    let overlay = null;
    let tooltip = null;
    let currentPage = null;
    let currentStepIndex = 0;
    let steps = [];
    let previousFocus = null;
    let renderPage, target, pairedField, observer, previousScroll;
    let pending, sample, frame;
    const undo = [];
    let isActive = false;
    let owner = null;
    const memory = new Map();

    /* --- localStorage 관리 --- */
    function userId() {
        return typeof UserStore !== 'undefined' ? UserStore.user?.uid || null : null;
    }

    function storageKey() {
        return globalThis.AppBackend ? STORAGE_KEY + ':supabase:' + (userId() || 'guest') : STORAGE_KEY;
    }

    function cleanPages(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
        return Object.fromEntries(Object.keys(ONBOARDING_STEPS).filter(page => typeof value[page] === 'boolean').map(page => [page, value[page]]));
    }

    function getDonePages() {
        const key = storageKey();
        try { return { ...cleanPages(JSON.parse(localStorage.getItem(key) || '{}')), ...memory.get(key) }; }
        catch { return memory.get(key) || {}; }
    }

    function writePages(value) {
        const pages = cleanPages(value), key = storageKey();
        memory.set(key, pages);
        try { localStorage.setItem(key, JSON.stringify(pages)); } catch (_) {}
        return pages;
    }

    // 화면마다 완료 시점부터 1시간. 로그인한 계정의 영구 저장소와 분리한다.
    const guestKey = STORAGE_KEY + ':pending-guest';
    const guestTTL = 60 * 60 * 1000;
    let guestFallback, expiryTimer;

    function guestPages(change) {
        const now = Date.now();
        let stored = guestFallback;
        if (stored === undefined) {
            try { stored = localStorage.getItem(guestKey); } catch (_) {}
        }
        let parsed;
        try { parsed = JSON.parse(stored || '{}'); } catch (_) {}
        const pages = {};
        for (const page of Object.keys(ONBOARDING_STEPS)) {
            const entry = parsed?.[page];
            if (Number.isSafeInteger(entry?.expiresAt) && entry.expiresAt > now &&
                entry.expiresAt <= now + guestTTL && (entry.owner === null || typeof entry.owner === 'string')) {
                pages[page] = entry;
            }
        }
        change?.(pages);
        const entries = Object.values(pages);
        const next = entries.length ? JSON.stringify(pages) : null;
        if (next !== (stored ?? null) || guestFallback !== undefined) {
            try {
                if (next) localStorage.setItem(guestKey,next);
                else localStorage.removeItem(guestKey);
                guestFallback = undefined;
            } catch (_) { guestFallback = next; }
        }
        window.clearTimeout?.(expiryTimer);
        if (entries.length) expiryTimer = window.setTimeout?.(()=>guestPages(),
            Math.min(...entries.map(entry=>entry.expiresAt))-now);
        return pages;
    }
    guestPages();
    window.addEventListener?.('storage', event => {
        if (event.key === guestKey || event.key === null) guestPages();
    });

    function syncPages(merged) {
        const uid = userId(), backend = globalThis.AppBackend;
        if (!uid || !backend?.syncOnboarding) return;
        const claimed = {};
        if (backend.capabilities?.guestOnboardingTransfer !== false && globalThis.location?.pathname !== '/demo') {
            guestPages(pages => {
                for (const [page,entry] of Object.entries(pages)) {
                    if (entry.owner === null) entry.owner = uid;
                    if (entry.owner === uid) claimed[page] = entry.expiresAt;
                }
            });
        }
        const patch = {...merged};
        for (const page of Object.keys(claimed)) patch[page] = true;
        return backend.syncOnboarding(patch).then(result => {
            if (userId() !== uid || !result?.success || !result.onboarding) return;
            const confirmed = {};
            guestPages(pages => {
                for (const [page,expiry] of Object.entries(claimed)) {
                    if (pages[page]?.owner !== uid || pages[page].expiresAt !== expiry ||
                        result.onboarding[page] !== true) continue;
                    confirmed[page] = true;
                    delete pages[page];
                }
            });
            if (Object.keys(confirmed).length) writePages({...getDonePages(),...confirmed});
        }).catch(()=>{}); // 연결 복구 또는 다음 로그인 때 같은 계정으로 재시도한다.
    }
    window.addEventListener?.('online', () => {
        if (userId() && UserStore.isUserDataSyncDone && Object.values(guestPages()).some(e=>e.owner===userId())) {
            syncPages(getDonePages());
        }
    });

    function restore(value) {
        if (!userId()) return;
        const local = getDonePages(), server = cleanPages(value);
        const merged = { ...local, ...server };
        writePages(merged);
        return syncPages(merged);
    }

    function markPageDone(page) {
        if (owner !== userId()) return;
        if (!owner) {
            guestPages(pages=>{ pages[page] = {owner:null,expiresAt:Date.now()+guestTTL}; });
            return;
        }
        const done = writePages({ ...getDonePages(), [page]: true });
        if (Object.values(guestPages()).some(entry=>entry.owner === owner)) {
            // 이전 전송이 처리 중일 때 다른 화면의 완료가 서버 값을 되돌리지 않게 한다.
            syncPages(done);
        } else if (typeof saveUserSetting === 'function') saveUserSetting('onboarding', done);
    }

    function isPageDone(page) {
        return (userId() && getDonePages()[page] === true) || guestPages()[page]?.owner === userId();
    }

    function resetAllPages() {
        guestPages(pages=>{
            for (const page of Object.keys(pages)) if (pages[page].owner === userId()) delete pages[page];
        });
        if (!userId()) return;
        const cleared = writePages(Object.fromEntries(Object.keys(ONBOARDING_STEPS).map(page => [page, false])));
        if (userId() && typeof saveUserSetting === 'function') saveUserSetting('onboarding', cleared);
    }

    function authChanged(autoStart = false) {
        if ((isActive && owner !== userId()) || (pending && pending.owner !== userId())) stop();
        if (!autoStart || !userId()) return;
        const expectedOwner = userId();
        // 로그인 직후 보류된 초기 라우팅이 끝난 현재 화면을 기준으로 시작한다.
        setTimeout(() => {
            if (userId() === expectedOwner && !isActive) start(UIStore.mode);
        }, 300);
    }

    function handleKeydown(event) {
        if (!isActive) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); stop(); return; }
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); event.stopImmediatePropagation(); return; }
        if (event.key === 'Tab') {
            const buttons = [...tooltip.querySelectorAll('button:not(:disabled)')];
            const index = buttons.indexOf(document.activeElement);
            const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : (index + 1) % buttons.length;
            event.preventDefault(); event.stopImmediatePropagation(); buttons[next]?.focus({ preventScroll: true });
        } else if (!tooltip.contains(event.target)) { event.preventDefault(); event.stopImmediatePropagation(); }
    }

    function protectDraft(event) {
        if (isActive && !tooltip.contains(event.target) && !overlay.contains(event.target)) {
            event.preventDefault(); event.stopImmediatePropagation();
        }
    }

    /* --- DOM 요소 생성/제거 --- */
    function createOverlay() {
        if (overlay) return;

        // SVG 오버레이
        const svgNS = 'http://www.w3.org/2000/svg';
        overlay = document.createElementNS(svgNS, 'svg');
        overlay.setAttribute('class', 'onboarding-overlay');
        overlay.setAttribute('aria-hidden', 'true');
        overlay.innerHTML = `
            <defs>
                <mask id="onboarding-mask">
                    <rect x="0" y="0" width="100%" height="100%" fill="white"/>
                    <g id="onboarding-holes-container"></g>
                </mask>
            </defs>
            <rect class="onboarding-dim color-backdrop-navi" x="0" y="0" width="100%" height="100%" mask="url(#onboarding-mask)"/>
        `;
        overlay.addEventListener('click', () => tooltip?.querySelector('.onboarding-btn-next').click());
        document.body.appendChild(overlay);

        tooltip = document.createElement('div');
        tooltip.className = 'onboarding-tooltip color-surface-001 shape-rounded-lg shadow-modal';
        tooltip.tabIndex = -1;
        tooltip.setAttribute('role', 'dialog');
        tooltip.setAttribute('aria-modal', 'true');
        tooltip.setAttribute('aria-labelledby', 'onboarding-title');
        tooltip.setAttribute('aria-describedby', 'onboarding-instruction');
        tooltip.innerHTML = `
            <div class="onboarding-tooltip-header">
                <span class="color-text-theme onboarding-demo-label">${tourMsg`예시 데이터 · 종료 시 자동 복원`}</span>
                <span class="onboarding-step-counter color-surface-002 color-text-001 shape-capsule"></span>
            </div>
            <h2 id="onboarding-title" class="onboarding-tooltip-title color-text-000" tabindex="-1"></h2>
            <p id="onboarding-instruction" class="onboarding-tooltip-content color-text-001"></p>
            <div class="onboarding-tooltip-footer">
                <button type="button" class="onboarding-btn-skip ui-button ui-button--text color-text-001">${tourMsg`건너뛰기`}</button>
                <div class="onboarding-btn-group">
                    <button type="button" class="onboarding-btn-prev ui-button color-type001 border-basic shape-rounded002 color-disabled">${tourMsg`이전`}</button>
                    <button type="button" class="onboarding-btn-next ui-button color-theme shape-rounded002">${tourMsg`다음`}</button>
                </div>
            </div>`;
        tooltip.querySelector('.onboarding-btn-skip').onclick = () => stop(Boolean(owner));
        tooltip.querySelector('.onboarding-btn-prev').onclick = () => showStep(currentStepIndex - 1);
        tooltip.querySelector('.onboarding-btn-next').onclick = () => {
            if (currentStepIndex + 1 < steps.length) showStep(currentStepIndex + 1);
            else stop(true);
        };
        document.body.appendChild(tooltip);
    }

    // 실제 위치 화면의 기준 버튼과 배치 규칙을 사용하되 팝업 조작은 활성화하지 않는다.
    function positionDemoPopup() {
        if (getActiveViewMode() === 'mobile-card') return;
        const phase = steps[currentStepIndex][3];
        if (currentPage === 'inventory' && phase === 'filter') {
            const th = document.querySelector('.inventory-table th');
            AppOverlays.placePopup(target,th,{gap:0,fitBelow:true});
            return th;
        }
        if (currentPage !== 'location') return;
        if (phase?.startsWith('stock-')) {
            const chip = document.querySelector('#stock-rows .stock-printing button');
            AppOverlays.placePopup(document.getElementById('stock-popup'),chip,{fitBelow:phase==='stock-list'});
            return chip;
        } else if (phase === 'menu' || phase === 'delete') {
            const more = document.getElementById('location-more');
            AppOverlays.placePopup(document.getElementById('location-actions'),more,{rightBoundary:more});
            return more;
        }
    }

    function highlightRect() {
        const first = target.getBoundingClientRect();
        if (!pairedField) return first;
        const second = pairedField.getBoundingClientRect();
        const left = Math.min(first.left,second.left), top = Math.min(first.top,second.top);
        return new DOMRect(left,top,Math.max(first.right,second.right)-left,Math.max(first.bottom,second.bottom)-top);
    }

    function showStep(index) {
        if (!steps[index]) return;
        try {
            const [selector,title,content,phase] = steps[index];
            currentStepIndex = index;
            const overview = selector === null;
            target?.classList.remove('onboarding-hover');
            const element = renderPage(phase,selector);
            pairedField = null;
            if (Array.isArray(element)) [target,pairedField] = element;
            else target = overview ? null : element || document.querySelector(selector);
            if (!overview && !target) throw Error(tourMsg`안내 대상을 찾지 못했습니다.`);
            if (target?.matches('.app-navi-item--sidebar')) target.classList.add('onboarding-hover');
            tooltip.querySelector('h2').textContent = tourLabel(title);
            tooltip.querySelector('.onboarding-tooltip-content').textContent = tourLabel(content);
            tooltip.querySelector('.onboarding-step-counter').textContent = (index+1) + ' / ' + steps.length;
            tooltip.querySelector('.onboarding-btn-prev').disabled = !index;
            tooltip.querySelector('.onboarding-btn-next').textContent = index+1===steps.length ? tourMsg`완료` : tourMsg`다음`;
            tooltip.classList.toggle('onboarding-overview',overview);
            overlay.classList.toggle('onboarding-overview',overview);
            tooltip.scrollTop = 0;
            tooltip.focus({preventScroll:true});
            tooltip.classList.add('visible');
            observer?.disconnect();
            cancelAnimationFrame(frame);
            if (overview) {
                overlay.querySelector('#onboarding-holes-container').replaceChildren();
                tooltip.style.removeProperty('left');
                tooltip.style.removeProperty('top');
                window.scrollTo({top:0,behavior:'instant'});
                return;
            }
            observer?.observe(target);
            if (pairedField) observer?.observe(pairedField);
            observer?.observe(tooltip);
            if (!target.closest('.onboarding-panel.ui-overlay--popup')) {
                target.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
            }
            const rect = highlightRect();
            if (!target.closest('.onboarding-panel,.app-header,.app-navi--mobile,.app-sidebar') &&
                (rect.top < 84 || rect.bottom > innerHeight-90)) {
                target.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
            }
            updateOverlayHighlight();
            // ResizeObserver는 너비·높이가 그대로인 이동 애니메이션을 감지하지 못한다.
            const moving = [];
            for (let node = target; node; node = node.parentElement) {
                moving.push(...node.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)));
            }
            frame = requestAnimationFrame(function follow() {
                updateOverlayHighlight();
                if (moving.some(a => a.playState === 'running' || a.pending)) frame = requestAnimationFrame(follow);
            });
        } catch (error) {
            stop();
            console.warn('사용법을 표시하지 못했습니다.',error.message);
        }
    }

    function updateOverlayHighlight() {
        if (!isActive || !target) return;
        const anchor = positionDemoPopup();
        // 세로 공간이 부족할 때만 결과 창을 위로 옮겨 안내창 자리를 확보한다.
        if (target.classList.contains('onboarding-center')) {
            const half = target.offsetHeight/2;
            const available = innerHeight - tooltip.offsetHeight - 24 - half;
            target.style.top = Math.max(half+8,Math.min(innerHeight/2,available))+'px';
        }
        const rect = highlightRect();
        // 말풍선은 강조한 항목뿐 아니라 메뉴의 다른 항목과 기준 버튼도 피한다.
        const panel = target.closest('#location-actions,#stock-popup,.stock-printing');
        const bounds = panel ? panel.getBoundingClientRect() : rect;
        const width = tooltip.offsetWidth, height = tooltip.offsetHeight;
        const clamp = (value,limit) => Math.max(10,Math.min(value,limit-10));
        const x = clamp(rect.left+(rect.width-width)/2,innerWidth-width);
        const y = clamp(rect.top+(rect.height-height)/2,innerHeight-height);
        const vertical = [[x,bounds.bottom+14],[x,bounds.top-height-14]];
        const horizontal = [[bounds.right+14,y],[bounds.left-width-14,y]];
        const positions = anchor ? [...horizontal,...vertical] : [...vertical,...horizontal];
        const visible = ([l,t]) => l>=10 && t>=10 && l+width<=innerWidth-10 && t+height<=innerHeight-10;
        const trigger = anchor?.getBoundingClientRect();
        const fit = positions.find(([l,t]) => visible([l,t]) && (!trigger ||
            l+width<=trigger.left || l>=trigger.right || t+height<=trigger.top || t>=trigger.bottom)) || positions.find(visible);
        const [left,top] = fit || [x,rect.top>innerHeight-rect.bottom ? 10 : innerHeight-height-10];
        tooltip.style.left = left+'px';
        tooltip.style.top = top+'px';
        const holes = overlay.querySelector('#onboarding-holes-container');
        const hole = holes.firstElementChild || document.createElementNS('http://www.w3.org/2000/svg','rect');
        const chip = target.matches('.stock-printing button');
        const padding = chip ? 3 : 6;
        const radius = chip || target.id === 'manage-auto-loc-container' ? rect.height/2 + padding : 10;
        const leftEdge = Math.max(0,rect.left-padding);
        const topEdge = Math.max(0,rect.top-padding);
        for (const [name,value] of Object.entries({x:leftEdge,y:topEdge,
            width:Math.max(0,Math.min(innerWidth,rect.right+padding)-leftEdge),
            height:Math.max(0,Math.min(innerHeight,rect.bottom+padding)-topEdge),rx:radius,fill:'black'})) {
            hole.setAttribute(name,value);
        }
        if (!hole.parentNode) holes.appendChild(hole);
    }

    async function start(page, force = false) {
        if (!force && globalThis.location?.pathname === '/demo') return;
        if (!userId() && (!force || globalThis.AppBackend?.restoringSession)) return;
        if (!UserStore.isUserDataSyncDone || UIStore.mode !== page || !Object.hasOwn(ONBOARDING_STEPS,page)) return;
        if (!force && (pending || isActive || isPageDone(page) || document.activeElement?.matches('input:not([type=radio]):not([type=checkbox]), textarea, [contenteditable="true"]'))) return;
        if (document.querySelector('.modal:not([hidden]).open, #location-actions:not([hidden]), #stock-popup:not([hidden]), #location-detail .is-editing, #location-detail .is-moving, dialog[open], .ui-overlay__panel:not([hidden])[aria-modal="true"], #location-edit-sheet:not([hidden]), #location-input-overlay:not([hidden]), #mobile-entry-bottom-sheet:not([hidden]), #mobile-search-overlay:not([hidden])')) return;
        if (!sample || sample.page !== page || sample.lang !== document.documentElement.lang) {
            const request = {owner:userId()};
            pending = request;
            try {
                const {createDemo} = await import('./demo/session.js');
                const demo = await createDemo({ tour: true });
                if (pending !== request || request.owner !== userId()) return;
                sample = onboardingExample(demo.request('bootstrap'));
                sample.page = page;
                sample.lang = document.documentElement.lang;
                sample.cards = demo.cards;
                sample.card = demo.cards.find(card => card.cid === '4007');
                if (['add','move','discard'].includes(page)) {
                    // 안내 전용 세션에서 한 번만 실행한다. 이전 단계로 돌아가도 수량이 누적되지 않는다.
                    const [binder,deck] = sample.places;
                    const row = deck.entries.find(row=>row[6] === sample.card.cid);
                    if (page === 'add') {
                        demo.request('inventory/add-batch',{rows:[{variantId:row[9],location:binder.name,quantity:2}]},demo.cards);
                    } else {
                        demo.request('inventory/commands',{action:page,itemId:row[7],locationId:binder.id,quantity:1});
                    }
                    const after = onboardingExample(demo.request('bootstrap'));
                    const counts = after.places.slice(0,2).map(place=>place.entries.find(r=>r[6]===row[6])[3]);
                    sample.result = {counts,quantity:Math.abs(counts[page==='add'?0:1] -
                        (page==='add'?binder.entries.find(r=>r[6]===row[6])[3]:row[3]))};
                }
            } catch (error) {
                console.warn('사용법 예시를 준비하지 못했습니다.', error.message);
                return;
            } finally {
                if (pending === request) pending = null;
            }
            // 로드 중 화면 전환, 입력 시작, 계정 변경 여부까지 다시 검사한다.
            return start(page,force);
        }
        if (isActive) stop();
        owner = userId();
        if (globalThis.location?.pathname === '/demo') globalThis.AppFeedback?.dismissToast();
        previousFocus = document.activeElement;
        isActive = true;
        createOverlay();
        document.body.classList.add('onboarding-active');
        window.addEventListener('keydown', handleKeydown, true);
        window.addEventListener('pointerdown', protectDraft, true);
        window.addEventListener('pagehide', interrupt);
        window.addEventListener('resize', updateOverlayHighlight);
        window.addEventListener('scroll', updateOverlayHighlight, true);
        currentPage = page;
        steps = ONBOARDING_STEPS[page];
        if (!owner && page === 'home') {
            steps = steps.map(step => step[0] === '#auth-capsule-btn'
                ? [step[0],tourMsg`로그인`,tourMsg`로그인하면 보유 카드를 저장하고 다른 기기에서도 확인할 수 있습니다.`] : step);
        }
        if (sample.result) {
            const [binderCount,deckCount] = sample.result.counts;
            steps = steps.map(step => step[3] !== 'result' ? step : [
                step[0],step[1],tourLabel(step[2]) + ' ' + tourMsg`현재 ‘컬렉션 바인더’에 ${binderCount}장, ‘푸른 눈 덱’에 ${deckCount}장이 있습니다.`,step[3]
            ]);
        }
        previousScroll = [window.scrollX,window.scrollY];
        try {
            renderPage = mountOnboardingPage(page,undo,sample);
            observer = new ResizeObserver(updateOverlayHighlight);
            showStep(0);
        } catch (error) {
            stop();
            console.warn('사용법을 준비하지 못했습니다.',error.message);
        }
    }

    function interrupt() { stop(); }

    function stop(completed = false) {
        pending = null;
        if (!isActive) return;
        cancelAnimationFrame(frame);

        isActive = false;

        observer?.disconnect();
        target?.classList.remove('onboarding-hover');
        observer = target = pairedField = renderPage = null;
        while (undo.length) undo.pop()();

        window.removeEventListener('keydown', handleKeydown, true);
        window.removeEventListener('pointerdown', protectDraft, true);
        document.body.classList.remove('onboarding-active');
        window.removeEventListener('pagehide', interrupt);
        window.removeEventListener('resize', updateOverlayHighlight);
        window.removeEventListener('scroll', updateOverlayHighlight, true);
        overlay.remove();
        tooltip.remove();
        overlay = tooltip = null;
        window.scrollTo({left:previousScroll[0],top:previousScroll[1],behavior:'instant'});
        if (completed) markPageDone(currentPage);
        if (previousFocus?.isConnected && !previousFocus.closest('[inert],[hidden]')) previousFocus.focus({preventScroll:true});
        previousFocus = null;
        owner = null;
        currentPage = null;
        steps = [];
        currentStepIndex = 0;
    }

    /* --- Public API --- */
    return {
        start,
        stop,
        restore,
        authChanged,
        resetAllPages,
        isPageDone,
        updateHighlight: updateOverlayHighlight,
        isActive: () => isActive || Boolean(pending)
    };
})();
