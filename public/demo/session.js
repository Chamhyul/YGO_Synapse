// 공개 카탈로그에서 고른 한국어 판본만 포함한다. 세션마다 새 인벤토리를 만든다.
export async function createDemo({ tour = false } = {}) {
    const response = await fetch(new URL('./cards.json', import.meta.url), { credentials: 'omit' });
    if (!response.ok) throw Error('샘플 카드 로드 실패');
    const cards = await response.json();
    // 안내 전용 세션은 복제한 예시만 번역한다. 일반 데모의 저장값과 원본 판본은 그대로 둔다.
    const translate = value => globalThis.YgoI18n?.label?.(value) ?? value;
    const example = value => tour ? translate(value) : value;
    const sampleNames = new Set(['체험 계정', '컬렉션 바인더', '푸른 눈 덱', '교환용 박스', ...cards.map(card => card.name)]);
    const label = value => sampleNames.has(value) ? translate(value) : value;
    if (tour) {
        for (const card of cards) {
            card.name = example(card.name);
            for (const variant of card.variants) variant.rarity = example(variant.rarity);
        }
    }
    const profile = { userId: 'portfolio-demo', nickname: '체험 계정', revision: '1', createdAt: '2026-01-01T00:00:00Z' };
    const preferences = { hideMembershipVerify: true };
    const membership = { status: 'inactive' };
    const locations = [];
    const items = new Map();

    let nextPosition = 0;
    function place(name, isDeck = false) {
        let location = locations.find(entry => entry.name === name);
        if (!location) {
            location = { id: crypto.randomUUID(), name, isDeck, position: nextPosition++ };
            locations.push(location);
        }
        return location;
    }

    function put(source, location, quantity) {
        const existing = [...items.values()].find(item =>
            item.variantId === source.variantId && item.locationId === location.id);
        if (existing) {
            existing.quantity += quantity;
            return existing;
        }
        const item = { ...source, id: crypto.randomUUID(), locationId: location.id, locationName: location.name, quantity };
        items.set(item.id, item);
        return item;
    }

    function add(card, variant, location, quantity) {
        const printing = card.printings.find(p => p.id === variant.printingId);
        return put({ ...variant, variantId: variant.id, name: card.name, cid: card.cid,
            number: printing.number, locale: printing.locale }, location, quantity);
    }

    // 안내용 예시는 현재 체험 중인 보유 목록을 읽거나 덮어쓰지 않는다.
    let saved;
    if (!tour) {
        try { saved = JSON.parse(sessionStorage.getItem('inventory')); } catch {}
    }
    if (saved && Array.isArray(saved.items) && Array.isArray(saved.locations) && Array.isArray(saved.cards)) {
        profile.nickname = saved.nickname;
        profile.revision = saved.revision;
        Object.assign(preferences, saved.preferences);
        locations.push(...saved.locations);
        for (const location of locations) nextPosition = Math.max(nextPosition, location.position + 1);
        for (const item of saved.items) items.set(item.id, item);
        for (const card of saved.cards) {
            const index = cards.findIndex(seed => seed.cid === card.cid);
            if (index < 0) cards.push(card);
            else cards[index] = card;
        }
    } else {
        const binder = place(example('컬렉션 바인더'));
        const deck = place(example('푸른 눈 덱'), true);
        const box = place(example('교환용 박스'));
        for (const card of cards) {
            add(card, card.variants[0], binder, 1);
            if (['4007', '4842', '4342'].includes(card.cid)) add(card, card.variants[0], deck, card.cid === '4007' ? 3 : 1);
            if (['4041', '4088', '4844'].includes(card.cid)) add(card, card.variants[0], box, 2);
        }
    }

    // 새로 등록한 판본은 다음 문서에서도 추가 인증이나 카탈로그 요청 없이 표시한다.
    function save(catalog) {
        const owned = [...items.values()];
        const variants = new Set(owned.map(item => item.variantId));
        const extra = [];
        for (const card of catalog) {
            const selected = card.variants.filter(v => variants.has(v.id));
            if (!selected.length) continue;
            const keep = (list, key) => list.filter(row => selected.some(v => v[key] === row.id));
            extra.push({
                cid: card.cid, name: card.name, inventoryOnly: true, variants: selected,
                printings: keep(card.printings, 'printingId'), artworks: keep(card.artworks, 'artworkId'),
                rarities: keep(card.rarities, 'rarityId'),
                localizations: card.localizations.map(({locale, name}) => ({locale, name}))
            });
        }
        sessionStorage.setItem('inventory', JSON.stringify({
            nickname: profile.nickname, revision: profile.revision, preferences, locations, items: owned, cards: extra
        }));
    }
    if (!tour && !saved) save(cards);

    function update(result) {
        const fromRevision = profile.revision;
        profile.revision = String(Number(fromRevision) + 1);
        return { ...result, fromRevision, revision: profile.revision };
    }

    function handle(path, body, catalog) {
        if (path === 'bootstrap') return { profile, preferences, membership, locations, items: [...items.values()],
            generation: '1', inventoryState: 'active', hasProfile: true };
        if (path === 'membership') return { membership };
        if (path === 'preferences') return { preferences: Object.assign(preferences, body) };
        if (path === 'profile') {
            profile.nickname = body.nickname;
            return { profile };
        }
        if (path === 'inventory/add-batch') {
            const changed = new Map();
            const operationResults = body.rows.map(({ variantId, location, quantity }, requestIndex) => {
                const card = catalog.find(c => c.variants.some(v => v.id === variantId));
                if (!card || !location || !Number.isSafeInteger(quantity) || quantity < 1) {
                    return { requestIndex, status: 'fail', failReason: !card ? 'invalid_no' : !location ? 'no_loc' : 'invalid_qty', qty: 0 };
                }
                const item = add(card, card.variants.find(v => v.id === variantId), place(location), quantity);
                changed.set(item.id, item);
                return { requestIndex, status: 'success', qty: quantity };
            });
            return update({ changed: [...changed.values()], locations, operationResults });
        }
        if (path === 'inventory/commands') {
            const { itemId, quantity, action, locationId, requestId } = body;
            const item = items.get(itemId);
            const destination = locations.find(l => l.id === locationId);
            if (!item || !Number.isSafeInteger(quantity) || quantity < 1 || item.quantity < quantity ||
                !(action === 'discard' || (action === 'move' && destination && locationId !== item.locationId))) {
                throw Error('이동·제거할 수량과 위치를 확인해 주세요.');
            }
            const changed = [], deleted = [];
            item.quantity -= quantity;
            if (item.quantity) changed.push(item);
            else {
                items.delete(itemId);
                deleted.push(itemId);
            }
            if (action === 'move') changed.push(put(item, destination, quantity));
            return update({ requestId, changed, deleted });
        }
        if (path === 'locations') return update({ location: place(body.name, body.isDeck) });
        if (/^locations\/(rename|delete|move|merge)$/.test(path)) {
            const source = locations.find(l => l.id === body.locationId);
            const destination = locations.find(l => l.id === body.destinationId);
            if (!source || (['locations/move', 'locations/merge'].includes(path) && (!destination || destination === source))) {
                throw Error('보관 위치를 확인해 주세요.');
            }
            const contents = [...items.values()].filter(item => item.locationId === source.id);
            if (path === 'locations/rename') {
                if (locations.some(l => l !== source && l.name === body.name)) {
                    throw Error('이미 사용 중인 위치 이름입니다.');
                }
                Object.assign(source, { name: body.name, isDeck: body.isDeck });
                for (const item of contents) item.locationName = source.name;
            } else {
                for (const item of contents) {
                    if (destination) put(item, destination, item.quantity);
                    items.delete(item.id);
                }
                if (path !== 'locations/move') locations.splice(locations.indexOf(source), 1);
            }
            return update({ locationId: source.id });
        }
        throw Error('체험 모드에서는 지원하지 않는 기능입니다.');
    }

    // 화면에서 응답을 수정해도 세션에 저장한 수량과 위치는 유지한다.
    function request(path, body, catalog = cards) {
        const result = handle(path, body, catalog);
        if (!tour && body !== undefined) save(catalog);
        return structuredClone({ success: true, ...result });
    }
    return { cards, label, request };
}

// 아래 700×516 촬영 영역에서 Draw2가 반환한 좌표와 상위 5개 후보 순서를 보존한다.
// 지역별 이름과 같은 CIID의 원화 소스 ID만 공개 카탈로그에서 보충한다.
const photoResults = [
    {
        box: {"x":0.08826010697193526,"y":0.13496940134755772,"width":0.3785961533962174,"height":0.6987594327501291,"polygon":[{"x":0.08826010697193526,"y":0.1487168489871054},{"x":0.4528198902922379,"y":0.13496940134755772},{"x":0.46685626036815264,"y":0.819981386458139},{"x":0.10229647704784997,"y":0.8337288340976867}],"score":0.8642839193344116,"detector":"draw2"},
        candidates: [
            {"passcode":"46986414","cardName":"Dark Magician","score":0.822529,"cid":"4041","ciid":1,"names":{"ae":"Dark Magician","cn":"黑魔导","de":"Dunkler Magier","en":"Dark Magician","es":"Mago Oscuro","fr":"Magicien Sombre","it":"Mago Nero","ja":"ブラック・マジシャン","ko":"블랙 매지션","pt":"Mago Negro"},"sources":{"ko":"94","ja":"106","ae":"125","cn":"129","en":"138","de":"149","fr":"159","it":"169","es":"179","pt":"189"}},
            {"passcode":"31683874","cardName":"Fortune Fairy Ann","score":0.000134,"cid":"14554","ciid":1,"names":{"de":"Schicksalsfee Ann","en":"Fortune Fairy Ann","es":"Hada de la Fortuna Ann","fr":"Malicia, Sorcière de la Bonne Aventure","it":"Ann la Strega Indovina","ja":"占い魔女 アンちゃん","ko":"점쟁이 마녀 안","pt":"Fada Fortuna Ann"},"sources":{"ko":"7635","ja":"22584","en":"54454","de":"68747","fr":"83098","it":"97420","es":"111728","pt":"125835"}},
            {"passcode":"56532632","cardName":"Chivalry","score":0.000133,"cid":"9010","ciid":1,"names":{"de":"Ritterlichkeit","en":"Chivalry","es":"Caballerosidad","fr":"Chevalerie","it":"Cavalleria","ja":"威風堂々","ko":"위풍당당"},"sources":{"ko":"12608","ja":"27834","en":"58282","de":"72632","fr":"86917","it":"101310","es":"115545"}},
            {"passcode":"89739383","cardName":"Spellbook of Secrets","score":0.000128,"cid":"10187","ciid":1,"names":{"ae":"Spellbook of Secrets","cn":"格里莫之魔导书","de":"Magiebuch der Geheimnisse","en":"Spellbook of Secrets","es":"Libro de Magia de los Secretos","fr":"Livre de Magie des Secrets","it":"Libro di Magia dei Segreti","ja":"グリモの魔導書","ko":"그리모의 마도서","pt":"Livro de Magia dos Segredos"},"sources":{"ko":"1838","ja":"17223","ae":"31062","cn":"38355","en":"46613","de":"61033","fr":"75384","it":"89715","es":"104047","pt":"118202"}},
            {"passcode":"81470373","cardName":"Blackwing - Simoon the Poison Wind","score":0.000127,"cid":"13853","ciid":1,"names":{"ae":"Blackwing - Simoon the Poison Wind","cn":"黑羽－毒风之砂蒙","de":"Schwarzflügel - Simoon der Toxinwind","en":"Blackwing - Simoon the Poison Wind","es":"Alanegra - Simoon el Viento Envenenado","fr":"Aile Noire - Simoon le Vent Empoisonné","it":"Alanera - Simoon il Vento Tossico","ja":"BF－毒風のシムーン","ko":"BF－독풍의 시문","pt":"Asanegra - Simum, o Vento Venenoso"},"sources":{"ko":"5057","ja":"20324","ae":"34446","cn":"41675","en":"46720","de":"61140","fr":"75491","it":"89822","es":"104154","pt":"118311"}}
        ]
    },
    {
        box: {"x":0.5267203555344556,"y":0.14371373172474708,"width":0.39528050704021966,"height":0.7162838895272235,"polygon":[{"x":0.5496912461987541,"y":0.14371373172474708},{"x":0.9220008625746753,"y":0.16640583890706265},{"x":0.8990299719103767,"y":0.8599976212519707},{"x":0.5267203555344556,"y":0.837305514069655}],"score":0.9430588483810425,"detector":"draw2"},
        candidates: [
            {"passcode":"89631139","cardName":"Blue-Eyes White Dragon","score":0.880871,"cid":"4007","ciid":1,"names":{"ae":"Blue-Eyes White Dragon","cn":"青眼白龙","de":"Blauäugiger w. Drache","en":"Blue-Eyes White Dragon","es":"Dragón Blanco de Ojos Azules","fr":"Dragon Blanc aux Yeux Bleus","it":"Drago Bianco Occhi Blu","ja":"青眼の白龍","ko":"푸른 눈의 백룡","pt":"Dragão Branco de Olhos Azuis"},"sources":{"ja":"1","ko":"2","ae":"28","cn":"31","en":"38","de":"49","fr":"58","it":"67","es":"76","pt":"85"}},
            {"passcode":"44508094","cardName":"Stardust Dragon","score":0.000156,"cid":"7734","ciid":1,"names":{"ae":"Stardust Dragon","cn":"星尘龙","de":"Sternenstaubdrache","en":"Stardust Dragon","es":"Dragón de Polvo de Estrellas","fr":"Dragon Poussière d'Étoile","it":"Drago Polvere di Stelle","ja":"スターダスト・ドラゴン","ko":"스타더스트 드래곤","pt":"Dragão da Poeira Estelar"},"sources":{"ko":"2126","ja":"17914","ae":"34642","cn":"38881","en":"46741","de":"61161","fr":"75512","it":"89843","es":"104175","pt":"118332"}},
            {"passcode":"21123811","cardName":"Cosmic Blazar Dragon","score":9.6e-05,"cid":"12998","ciid":1,"names":{"ae":"Cosmic Blazar Dragon","cn":"宇宙耀变龙","de":"Kosmischer Blazardrache","en":"Cosmic Blazar Dragon","es":"Dragón Cósmico Blazar","fr":"Dragon Blazar Cosmique","it":"Drago Blazar Cosmico","ja":"コズミック・ブレイザー・ドラゴン","ko":"코즈믹 블레이저 드래곤","pt":"Dragão da Chama Cósmica"},"sources":{"ko":"3986","ja":"19401","ae":"34645","cn":"40811","en":"48595","de":"62858","fr":"77209","it":"91540","es":"105872","pt":"120072"}},
            {"passcode":"11091375","cardName":"Luster Dragon","score":8.8e-05,"cid":"5644","ciid":1,"names":{"ae":"Luster Dragon","cn":"蓝玉石龙","de":"Schimmerdrache","en":"Luster Dragon","es":"Dragón del Brillo","fr":"Dragon Étincelant","it":"Drago Avido","ja":"サファイアドラゴン","ko":"사파이어 드래곤","pt":"Dragão do Brilho"},"sources":{"ko":"10602","ja":"21096","ae":"32957","cn":"40547","en":"45340","de":"59790","fr":"74141","it":"88472","es":"102804","pt":"122315"}},
            {"passcode":"48452496","cardName":"Snake-Eyes Flamberge Dragon","score":8.3e-05,"cid":"19152","ciid":1,"names":{"ae":"Snake-Eyes Flamberge Dragon","cn":"蛇眼炎龙","de":"Schlangenauge Flambergendrache","en":"Snake-Eyes Flamberge Dragon","es":"Dragón Flamberge Ojo de Serpiente","fr":"Dragon Flamberge de l'Œil de Serpent","it":"Drago Flamberga Occhi di Serpente","ja":"蛇眼の炎龍","ko":"스네이크아이즈 플랑베르쥬 드래곤","pt":"Dragão Flambérgia Olho de Cobra"},"sources":{"ko":"4615","ja":"20119","ae":"34167","cn":"41830","en":"48383","de":"62629","fr":"76980","it":"91311","es":"105643","pt":"119825"}}
        ]
    }
];

export async function registrationPhoto(locale = 'ko') {
    const source = new Image();
    source.src = '/landing/screens/camera-cards-mobile-light.png';
    await source.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 700;
    canvas.height = 516;
    canvas.getContext('2d').drawImage(source,40,244,700,516,0,0,700,516);
    const image = new Image();
    image.src = canvas.toDataURL();
    await image.decode();
    const regions = photoResults.map(({box, candidates}) => ({
        ...box,
        candidates: candidates.map(({names, sources, ...match}) => ({
            ...match,
            cardName: names[locale] || match.cardName,
            url: '/api/v2/artwork-sources/' + (sources[locale] || sources.ko) + '.webp'
        }))
    }));
    return {image, selectedCid:'4007', regions};
}
