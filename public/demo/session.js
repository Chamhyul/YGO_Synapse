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
