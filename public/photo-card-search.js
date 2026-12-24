(function (root) {
    'use strict';
    const msg = globalThis.YgoI18n?.text ?? String.raw;


    const MAX_REGIONS = 100;
    const ANALYSIS_BATCH_SIZE = 10;
    const REGION_THUMBNAIL_SIZE = { width: 118, height: 172 };
    // 후보 확인은 기존 높이를 유지하고 사진 너비만 80%로 줄인다.
    const REVIEW_PREVIEW_ASPECT = 4 / 5;
    const CARD_ART_CROPS = [
        { x: 0, y: 0, width: 1, height: 1 },
    ];

    function createState(purpose) {
        return {
            file: null, image: null, objectUrl: '', regions: [], selectedId: null,
            purpose, root: null, busy: false, phase: 'upload', nextId: 1, revision: 0, pixels: null,
            viewMode: 'all', editDraft: null, editDirty: false, searchUiSuspended: false, analysisFailed: false,
        };
    }
    const states = { search: createState('search'), register: createState('register') };
    let state = states.search;
    let registrationInlineClose = null;
    let detectorRequestId = 0;
    let detectorWorker = null;
    let detectorReadyPromise = null;
    let detectorStatus = 'idle';
    const detectorPending = new Map();
    let learnedDetectorWorker = null;
    let learnedDetectorReadyPromise = null;
    let learnedDetectorRequestId = 0;
    const learnedDetectorPending = new Map();

    function clamp(value, min = 0, max = 1) { return Math.min(max, Math.max(min, value)); }
    function iou(a, b) {
        const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
        const x2 = Math.min(a.x + a.width, b.x + b.width), y2 = Math.min(a.y + a.height, b.y + b.height);
        const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
        return intersection / (a.width * a.height + b.width * b.height - intersection || 1);
    }

    function normalizeRegions(regions, options = {}) {
        const prepared = regions
            .map(r => ({ ...r, x: clamp(r.x), y: clamp(r.y), width: clamp(r.width, 0.05), height: clamp(r.height, 0.05), score: r.score || 0 }))
            .filter(r => r.x + r.width <= 1.02 && r.y + r.height <= 1.02)
            // Oversized quads are usually a desk mat, acrylic holder or the
            // photograph boundary. If a photo truly contains only a tightly
            // cropped card, readFile() still supplies the full-image fallback.
            .filter(r => options.learned || r.width * r.height <= 0.72)
            .filter(r => {
                if (options.learned) return true;
                const touchedEdges = Number(r.x <= 0.015) + Number(r.y <= 0.015)
                    + Number(r.x + r.width >= 0.985) + Number(r.y + r.height >= 0.985);
                return touchedEdges < 2;
            });
        const areas = prepared.map(region => region.width * region.height).sort((a, b) => a - b);
        const medianArea = areas[Math.floor(areas.length / 2)] || 0;
        const sizeBalanced = !options.learned && prepared.length >= 4
            ? prepared.filter(region => region.width * region.height <= medianArea * 1.75)
            : prepared;
        return sizeBalanced
            .sort((a, b) => b.score - a.score)
            .filter((region, index, all) => !all.slice(0, index).some(kept => {
                const overlap = iou(region, kept);
                const x1 = Math.max(region.x, kept.x), y1 = Math.max(region.y, kept.y);
                const x2 = Math.min(region.x + region.width, kept.x + kept.width);
                const y2 = Math.min(region.y + region.height, kept.y + kept.height);
                const contained = Math.max(0, x2 - x1) * Math.max(0, y2 - y1) / (region.width * region.height || 1);
                return overlap > 0.55 || contained > 0.82;
            }))
            .slice(0, MAX_REGIONS);
    }

    function sortRegionsReadingOrder(regions) {
        const rows = [];
        [...regions].sort((left, right) => (left.y + left.height / 2) - (right.y + right.height / 2)).forEach(region => {
            const centerY = region.y + region.height / 2;
            let row = rows.find(item => Math.abs(centerY - item.centerY) <= Math.max(region.height, item.averageHeight) * .42);
            if (!row) {
                row = { regions: [], centerY, averageHeight: region.height };
                rows.push(row);
            }
            row.regions.push(region);
            row.centerY = row.regions.reduce((sum, item) => sum + item.y + item.height / 2, 0) / row.regions.length;
            row.averageHeight = row.regions.reduce((sum, item) => sum + item.height, 0) / row.regions.length;
        });
        return rows.sort((left, right) => left.centerY - right.centerY)
            .flatMap(row => row.regions.sort((left, right) => (left.x + left.width / 2) - (right.x + right.width / 2)));
    }

    function orderQuad(points) {
        if (!Array.isArray(points) || points.length !== 4) return null;
        const topLeft = points.reduce((best, p) => p.x + p.y < best.x + best.y ? p : best);
        const bottomRight = points.reduce((best, p) => p.x + p.y > best.x + best.y ? p : best);
        const topRight = points.reduce((best, p) => p.x - p.y > best.x - best.y ? p : best);
        const bottomLeft = points.reduce((best, p) => p.x - p.y < best.x - best.y ? p : best);
        return [topLeft, topRight, bottomRight, bottomLeft];
    }

    // Lightweight edge-component detector. Identity matching never uses the frame;
    // the frame is only a locator for the artwork crops produced below.
    function detectRegionsFromImageData(imageData) {
        const { data, width, height } = imageData;
        const gray = new Uint8Array(width * height);
        for (let i = 0; i < gray.length; i++) gray[i] = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8;
        const edge = new Uint8Array(gray.length);
        let total = 0, samples = 0;
        for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
            const p = y * width + x;
            const magnitude = Math.abs(gray[p + 1] - gray[p - 1]) + Math.abs(gray[p + width] - gray[p - width]);
            total += magnitude; samples++;
        }
        const threshold = Math.max(30, (total / Math.max(1, samples)) * 2.2);
        for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
            const p = y * width + x;
            const magnitude = Math.abs(gray[p + 1] - gray[p - 1]) + Math.abs(gray[p + width] - gray[p - width]);
            if (magnitude >= threshold) edge[p] = 1;
        }
        // Join small gaps so the four card edges form one component.
        const joined = edge.slice();
        for (let y = 2; y < height - 2; y++) for (let x = 2; x < width - 2; x++) {
            const p = y * width + x;
            let count = 0;
            for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) count += edge[p + dy * width + dx];
            if (count >= 3) joined[p] = 1;
        }
        const visited = new Uint8Array(joined.length), found = [];
        for (let start = 0; start < joined.length; start++) {
            if (!joined[start] || visited[start]) continue;
            const queue = [start]; visited[start] = 1;
            let head = 0, minX = width, minY = height, maxX = 0, maxY = 0, count = 0;
            while (head < queue.length) {
                const p = queue[head++], x = p % width, y = Math.floor(p / width);
                minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); count++;
                for (const offset of [-1, 1, -width, width]) {
                    const n = p + offset;
                    if (n < 0 || n >= joined.length || visited[n] || !joined[n]) continue;
                    if ((offset === -1 || offset === 1) && Math.floor(n / width) !== y) continue;
                    visited[n] = 1; queue.push(n);
                }
            }
            const boxW = maxX - minX + 1, boxH = maxY - minY + 1, area = boxW * boxH;
            const areaRatio = area / (width * height), ratio = Math.min(boxW, boxH) / Math.max(boxW, boxH);
            const density = count / area;
            if (areaRatio >= 0.025 && areaRatio <= 0.92 && ratio >= 0.48 && ratio <= 0.82 && density >= 0.025) {
                found.push({ x: minX / width, y: minY / height, width: boxW / width, height: boxH / height, score: areaRatio + density });
            }
        }
        return normalizeRegions(found);
    }

    function ensureDetectorWorker() {
        if (detectorReadyPromise) return detectorReadyPromise;
        detectorStatus = 'loading';
        detectorWorker = new Worker('photo-card-worker.js?v=23');
        detectorReadyPromise = new Promise((resolve, reject) => {
            const initializationTimer = setTimeout(() => reject(new Error('OpenCV 초기화가 120초를 초과했습니다.')), 120000);
            detectorWorker.onmessage = event => {
                const message = event.data || {};
                if (message.type === 'progress') {
                    console.info(`[PhotoCardSearch] OpenCV Worker: ${JSON.stringify(message)}`);
                    return;
                }
                if (message.type === 'ready') {
                    clearTimeout(initializationTimer);
                    detectorStatus = 'ready';
                    console.info('[PhotoCardSearch] OpenCV Worker ready');
                    resolve(detectorWorker);
                    return;
                }
                if (message.type === 'init-error') {
                    clearTimeout(initializationTimer);
                    detectorStatus = 'error';
                    reject(new Error(`OpenCV 초기화 실패: ${message.error}`));
                    return;
                }
                if (message.type !== 'result') return;
                const pending = detectorPending.get(message.requestId);
                if (!pending) return;
                detectorPending.delete(message.requestId);
                clearTimeout(pending.timer);
                if (message.error) pending.reject(new Error(`OpenCV 분석 실패: ${message.error}`));
                else pending.resolve(normalizeRegions(message.regions || []));
            };
            detectorWorker.onerror = event => {
                clearTimeout(initializationTimer);
                detectorStatus = 'error';
                const error = new Error(`OpenCV Worker 오류: ${event.message || '알 수 없는 오류'}`);
                detectorPending.forEach(pending => { clearTimeout(pending.timer); pending.reject(error); });
                detectorPending.clear();
                reject(error);
            };
            detectorWorker.postMessage({ type: 'init' });
        });
        return detectorReadyPromise;
    }

    async function detectWithOpenCv(imageData) {
        const worker = await ensureDetectorWorker();
        const requestId = ++detectorRequestId;
        detectorStatus = 'analyzing';
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                detectorPending.delete(requestId);
                reject(new Error('OpenCV 사진 분석이 30초를 초과했습니다.'));
            }, 30000);
            detectorPending.set(requestId, {
                resolve: regions => { detectorStatus = 'ready'; resolve(regions); },
                reject: error => { detectorStatus = 'ready'; reject(error); },
                timer,
            });
            worker.postMessage({ type: 'analyze', requestId, imageData });
        });
    }

    function ensureLearnedDetectorWorker() {
        if (learnedDetectorReadyPromise) return learnedDetectorReadyPromise;
        learnedDetectorWorker = new Worker('photo-card-model-worker.js?v=2');
        learnedDetectorReadyPromise = new Promise((resolve, reject) => {
            const worker = learnedDetectorWorker;
            const fail = error => {
                clearTimeout(timer); worker.terminate();
                learnedDetectorPending.forEach(pending => { clearTimeout(pending.timer); pending.reject(error); });
                learnedDetectorPending.clear(); learnedDetectorReadyPromise = null; learnedDetectorWorker = null;
                reject(error);
            };
            const timer = setTimeout(() => fail(new Error('학습형 카드 검출기 초기화가 120초를 초과했습니다.')), 120000);
            learnedDetectorWorker.onmessage = event => {
                const message = event.data || {};
                if (message.type === 'progress') {
                    console.info(`[PhotoCardSearch] DRAW 2: ${message.stage}`);
                    return;
                }
                if (message.type === 'ready') {
                    clearTimeout(timer);
                    resolve(learnedDetectorWorker);
                    return;
                }
                if (message.type === 'init-error') {
                    fail(new Error(`학습형 카드 검출기 초기화 실패: ${message.error}`));
                    return;
                }
                if (message.type !== 'result') return;
                const pending = learnedDetectorPending.get(message.requestId);
                if (!pending) return;
                learnedDetectorPending.delete(message.requestId);
                clearTimeout(pending.timer);
                if (message.error) pending.reject(new Error(`학습형 카드 검출 실패: ${message.error}`));
                else pending.resolve(normalizeRegions(message.regions || [], { learned: true }));
            };
            learnedDetectorWorker.onerror = event => {
                fail(new Error(`학습형 카드 검출기 오류: ${event.message || '알 수 없는 오류'}`));
            };
            learnedDetectorWorker.postMessage({ type: 'init' });
        });
        return learnedDetectorReadyPromise;
    }

    async function detectWithLearnedModel(imageData) {
        const worker = await ensureLearnedDetectorWorker();
        const requestId = ++learnedDetectorRequestId;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                learnedDetectorPending.delete(requestId);
                worker.terminate(); learnedDetectorWorker = null; learnedDetectorReadyPromise = null;
                reject(new Error('학습형 카드 검출이 30초를 초과했습니다.'));
            }, 30000);
            learnedDetectorPending.set(requestId, { resolve, reject, timer });
            worker.postMessage({ type: 'analyze', requestId, imageData });
        });
    }

    async function detectRegions(image) {
        // Keep narrow gaps between adjacent cards and sleeve borders intact.
        // The former 480px cap erased these features before OpenCV saw them.
        const scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
        if (typeof Worker !== 'function') return detectRegionsFromImageData(imageData);
        try {
            const learnedRegions = await detectWithLearnedModel(imageData);
            if (learnedRegions.length) return learnedRegions;
            console.warn('[PhotoCardSearch] DRAW 2가 카드 영역을 찾지 못해 OpenCV로 전환합니다.');
        } catch (learnedError) {
            console.warn('[PhotoCardSearch]', learnedError);
        }
        try {
            return await detectWithOpenCv(imageData);
        } catch (openCvError) {
            console.warn('[PhotoCardSearch]', openCvError);
            if (typeof showToast === 'function') showToast('학습형·OpenCV 검출에 실패해 경량 검출기로 전환합니다.', 'toast-error');
            return detectRegionsFromImageData(imageData);
        }
    }

    function makeRegion(box, source = 'auto', owner = state) {
        return { id: `photo-region-${owner.nextId++}`, source, ...box, status: 'unresolved', candidates: [], searchCrops: [], selected: null, manualName: '', reviewed: false };
    }

    function regionPolygon(region) {
        const { x, y, width, height } = region;
        return (region.polygon || [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }])
            .map(point => ({ x: clamp(point.x), y: clamp(point.y) }));
    }

    function boundsFromPolygon(polygon) {
        const xs = polygon.map(point => point.x), ys = polygon.map(point => point.y);
        const x = Math.min(...xs), y = Math.min(...ys);
        return { x, y, width: Math.max(.01, Math.max(...xs) - x), height: Math.max(.01, Math.max(...ys) - y) };
    }

    function orderedRegionPolygon(region) {
        const polygon = regionPolygon(region);
        const ordered = orderQuad(polygon);
        return ordered && new Set(ordered).size === 4 ? ordered.map(point => ({ ...point })) : polygon;
    }

    function beginRegionEdit(region, scrollPosition = null) {
        state.selectedId = region.id;
        state.viewMode = 'edit';
        state.editDraft = orderedRegionPolygon(region);
        state.editDirty = false;
        render();
        if (scrollPosition) requestAnimationFrame(() => {
            const scroll = state.root?.querySelector('.photo-region-grid-scroll');
            if (scroll) {
                scroll.scrollLeft = scrollPosition.left || 0;
                scroll.scrollTop = scrollPosition.top || 0;
            }
        });
    }

    function cancelRegionEdit() {
        const region = state.regions.find(item => item.id === state.selectedId);
        if (!region) return;
        state.editDraft = orderedRegionPolygon(region);
        state.editDirty = false;
        render();
    }

    function confirmRegionEdit() {
        if (!state.editDirty || !state.editDraft) return;
        const region = state.regions.find(item => item.id === state.selectedId);
        if (!region) return;
        const polygon = orderedRegionPolygon({ ...region, polygon: state.editDraft });
        Object.assign(region, boundsFromPolygon(polygon), { polygon, candidates: [], searchCrops: [], selected: null, status: 'unresolved', reviewed: false, thumbnail: '' });
        state.editDirty = false;
        render();
    }

    function showAllRegions() {
        state.viewMode = 'all';
        state.selectedId = null;
        state.editDraft = null;
        state.editDirty = false;
        render();
    }

    function removeRegion(regionId) {
        state.regions = state.regions.filter(region => region.id !== regionId);
        if (state.selectedId === regionId) showAllRegions();
        else render();
    }

    function regionThumbnail(region, view = state) {
        if (region.thumbnail) return region.thumbnail;
        const canvas = document.createElement('canvas');
        canvas.width = REGION_THUMBNAIL_SIZE.width;
        canvas.height = REGION_THUMBNAIL_SIZE.height;
        const context = canvas.getContext('2d');
        if (root.PhotoCardGeometry) {
            try {
                if (!view.pixels) {
                    const source = document.createElement('canvas');
                    const scale = Math.min(1, 1800 / Math.max(view.image.naturalWidth, view.image.naturalHeight));
                    source.width = Math.round(view.image.naturalWidth * scale);
                    source.height = Math.round(view.image.naturalHeight * scale);
                    const sourceContext = source.getContext('2d', { willReadFrequently: true });
                    sourceContext.drawImage(view.image, 0, 0, source.width, source.height);
                    view.pixels = sourceContext.getImageData(0, 0, source.width, source.height);
                }
                const crop = root.PhotoCardGeometry.cropPixels(
                    view.pixels,
                    regionPolygon(region),
                    { x: 0, y: 0, width: 1, height: 1 },
                    canvas.width,
                    canvas.height,
                );
                context.putImageData(new ImageData(crop.data, crop.width, crop.height), 0, 0);
                region.thumbnail = canvas.toDataURL('image/jpeg', .82);
                return region.thumbnail;
            } catch (error) {
                console.warn('[PhotoCardSearch] 영역 썸네일 원근 보정 실패', error);
            }
        }
        const padding = .04;
        const x = clamp(region.x - padding), y = clamp(region.y - padding);
        const width = Math.min(1 - x, region.width + padding * 2), height = Math.min(1 - y, region.height + padding * 2);
        const sourceWidth = width * view.image.naturalWidth;
        const sourceHeight = height * view.image.naturalHeight;
        const scale = Math.min(canvas.width / sourceWidth, canvas.height / sourceHeight);
        const drawWidth = sourceWidth * scale;
        const drawHeight = sourceHeight * scale;
        context.fillStyle = '#111';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(view.image, x * view.image.naturalWidth, y * view.image.naturalHeight,
            sourceWidth, sourceHeight, (canvas.width - drawWidth) / 2, (canvas.height - drawHeight) / 2, drawWidth, drawHeight);
        region.thumbnail = canvas.toDataURL('image/jpeg', .78);
        return region.thumbnail;
    }

    function previewLayerStyle(region = null, maximumWidth = null, reviewing = false, view = state) {
        const frameAspect = reviewing ? REVIEW_PREVIEW_ASPECT : 1;
        const aspect = view.image.naturalWidth / view.image.naturalHeight / frameAspect;
        if (!region) {
            const width = aspect >= 1 ? 100 : 100 * aspect;
            const height = aspect >= 1 ? 100 / aspect : 100;
            return `left:${(100 - width) / 2}%;top:${(100 - height) / 2}%;width:${width}%;height:${height}%;`;
        }
        const bounds = boundsFromPolygon((!reviewing && view.editDraft) || regionPolygon(region));
        const mobile = document.documentElement.classList.contains('is-mobile-device');
        const size = reviewing && !mobile ? 72 : 78;
        let width = size / Math.max(bounds.width, bounds.height / aspect);
        if (Number.isFinite(maximumWidth)) width = Math.min(width, maximumWidth);
        const height = width / aspect;
        const centerX = bounds.x + bounds.width / 2, centerY = bounds.y + bounds.height / 2;
        const frameCenterX = reviewing ? 50 : mobile ? 37 : 39;
        const frameCenterY = reviewing && !mobile ? 44 : 50;
        return `left:${frameCenterX - width * centerX}%;top:${frameCenterY - height * centerY}%;width:${width}%;height:${height}%;`;
    }

    function renderPreview(editing, reviewRegion = null, view = state) {
        const selected = view.regions.find(region => region.id === view.selectedId);
        const layerStyle = previewLayerStyle(reviewRegion || (editing ? selected : null), null, Boolean(reviewRegion), view);
        let overlays = '';
        if (editing && selected && view.editDraft) {
            const points = view.editDraft.map(point => `${point.x * 1000},${point.y * 1000}`).join(' ');
            const handles = view.editDraft.map((point, index) => `<button type="button" class="photo-region-handle corner-${index}" data-handle="${index}" aria-label="${msg`${index + 1}번 꼭짓점`}" style="left:${point.x * 100}%;top:${point.y * 100}%"></button>`).join('');
            overlays = `<svg class="photo-region-edit-overlay" viewBox="0 0 1000 1000" preserveAspectRatio="none"><polygon points="${points}"></polygon></svg>${handles}`;
        } else if (!reviewRegion) {
            overlays = view.regions.map((region, index) => {
                const clip = region.polygon ? `clip-path:polygon(${region.polygon.map(point => `${((point.x - region.x) / region.width) * 100}% ${((point.y - region.y) / region.height) * 100}%`).join(',')});` : '';
                const resolved = Boolean(region.reviewed && (region.selected || (region.status === 'manual' && region.manualName.trim())));
                return `<button type="button" class="photo-region-box${region.id === view.selectedId ? ' selected' : ''}${resolved ? ' resolved' : ''}" data-region-id="${region.id}" style="left:${region.x * 100}%;top:${region.y * 100}%;width:${region.width * 100}%;height:${region.height * 100}%;${clip}"><span>${index + 1}</span></button>`;
            }).join('');
        }
        const label = reviewRegion ? msg`${view.regions.indexOf(reviewRegion) + 1}번 카드 사진` : msg`분석할 사진`;
        const frameStyle = reviewRegion ? ` style="aspect-ratio: ${REVIEW_PREVIEW_ASPECT}"` : '';
        return `<div class="photo-preview"${frameStyle}><div class="photo-image-layer" style="${layerStyle}"><img src="${view.objectUrl}" alt="${label}">${overlays}</div></div>`;
    }

    function cropArtwork(image, region, pattern) {
        if (root.PhotoCardGeometry) {
            if (!state.pixels) {
                const source = document.createElement('canvas');
                const scale = Math.min(1, 1800 / Math.max(image.naturalWidth, image.naturalHeight));
                source.width = Math.round(image.naturalWidth * scale); source.height = Math.round(image.naturalHeight * scale);
                const ctx = source.getContext('2d', { willReadFrequently: true });
                ctx.drawImage(image, 0, 0, source.width, source.height);
                state.pixels = ctx.getImageData(0, 0, source.width, source.height);
            }
            const {x,y,width,height} = region;
            const polygon = region.polygon || [{x,y},{x:x+width,y},{x:x+width,y:y+height},{x,y:y+height}];
            const crop = root.PhotoCardGeometry.cropPixels(state.pixels, polygon, pattern, 224, 224);
            const canvas = document.createElement('canvas'); canvas.width=crop.width; canvas.height=crop.height;
            canvas.getContext('2d').putImageData(new ImageData(crop.data,crop.width,crop.height),0,0);
            return canvas.toDataURL('image/jpeg', .9);
        }
        let rx = region.x, ry = region.y, rw = region.width, rh = region.height;
        // Axis-aligned portrait/landscape correction for 90-degree photos.
        const landscape = rw > rh;
        const canvas = document.createElement('canvas');
        canvas.width = 224; canvas.height = 224;
        const context = canvas.getContext('2d');
        if (!landscape) {
            context.drawImage(image,
                (rx + rw * pattern.x) * image.naturalWidth, (ry + rh * pattern.y) * image.naturalHeight,
                rw * pattern.width * image.naturalWidth, rh * pattern.height * image.naturalHeight,
                0, 0, canvas.width, canvas.height);
        } else {
            context.save(); context.translate(canvas.width, 0); context.rotate(Math.PI / 2);
            context.drawImage(image,
                (rx + rw * pattern.y) * image.naturalWidth, (ry + rh * (1 - pattern.x - pattern.width)) * image.naturalHeight,
                rw * pattern.height * image.naturalWidth, rh * pattern.width * image.naturalHeight,
                0, 0, canvas.height, canvas.width);
            context.restore();
        }
        return canvas.toDataURL('image/jpeg', 0.86);
    }

    async function readFile(file) {
        if (!registrationActive(state)) return;
        if (!file || !file.type.startsWith('image/')) throw new Error(msg`이미지 파일을 선택해주세요.`);
        if (file.size > 12 * 1024 * 1024) throw new Error(msg`사진은 12MB 이하여야 합니다.`);
        const owner = state;
        owner.ocrController?.abort();
        owner.suggestionController?.abort();
        owner.diagnostics = null;
        const revision = ++owner.revision;
        const isCurrent = () => revision === owner.revision && registrationActive(owner);
        owner.busy = false; owner.phase = 'detecting'; owner.image = null; owner.pixels = null;
        owner.analysisFailed = false;
        syncSearchControls(); keepDesktopPhotoPanelOpen(); render();
        if (owner.objectUrl) URL.revokeObjectURL(owner.objectUrl);
        owner.objectUrl = URL.createObjectURL(file);
        const image = new Image();
        try {
            await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error(msg`사진을 열 수 없습니다.`)); image.src = owner.objectUrl; });
        } catch (error) {
            if (!isCurrent()) return;
            owner.phase = 'upload';
            syncSearchControls();
            if (state !== owner) return;
            render();
            throw error;
        }
        if (!isCurrent()) return;
        owner.file = file; owner.image = image; owner.regions = []; owner.selectedId = null;
        owner.phase = 'detecting';
        if (state === owner) { keepDesktopPhotoPanelOpen(); render(); }
        try {
            const detected = await detectRegions(image);
            if (!isCurrent()) return;
            owner.regions = sortRegionsReadingOrder((detected.length ? detected : [{ x: 0, y: 0, width: 1, height: 1, score: 0 }]).map(box => makeRegion(box, 'auto', owner)));
            owner.selectedId = null;
            owner.viewMode = 'all'; owner.editDraft = null; owner.editDirty = false;
            owner.phase = 'selecting';
        } catch (error) {
            if (!isCurrent()) return;
            owner.phase = 'upload'; owner.image = null; owner.file = null; syncSearchControls();
            if (state === owner) throw error;
        } finally { if (isCurrent() && state === owner) render(); }
    }

    async function candidateName(cid, fallback) {
        const name = fallback || `CID ${cid}`;
        try {
            const response = await callApi('getCardMetadata', { cid });
            const language = typeof extractLangData === 'function' ? extractLangData(response) : null;
            return language?.[0] || response?.name || name;
        } catch (_) { return name; }
    }

    function photoSelection(candidate) {
        return {
            cid: candidate.cid ? String(candidate.cid) : null,
            passcode: candidate.passcode,
            ciid: Number(candidate.ciid),
            cardName: candidate.cardName,
            ...(candidate.artworkKey ? { artworkKey: candidate.artworkKey } : {}),
        };
    }

    async function reviewNumbers(candidates, readings) {
        if (!candidates.length || !root.PhotoCardOCR?.matchCandidates || !root.AppBackend?.photoNumberOptions) return null;
        try {
            const options = await root.AppBackend.photoNumberOptions(candidates.slice(0,3));
            const match = root.PhotoCardOCR.matchCandidates(readings,options);
            return {match,options:match ? null : options};
        } catch {
            // 일부 카드의 번호를 조회하지 못하면 직접 선택을 유지한다.
            return {match:null,options:null};
        }
    }

    function candidateSelection(region,index) {
        const item = photoSelection(region.candidates[index]);
        const match = region.numberReview?.match;
        if (match?.index === index && match.number) item.printingNumber = match.number;
        return item;
    }

    function startDiagnostics(owner, regions) {
        if (owner.purpose !== 'register' || root.location?.port !== '5005' ||
            !root.AppBackend?.capabilities?.photoOcrDiagnostics || !root.crypto?.randomUUID) return null;
        const id = root.crypto.randomUUID();
        let seq = 0, warned = false;
        let pending = Promise.resolve();
        const items = regions.map(() => {
            const item = {raw:[],ocr:'unavailable',inputs:[]};
            // 첫 컬러 영역과 마지막 보정 결과가 뒤늦게 와도 중복 이미지를 먼저 내보낸다.
            const priorities = {wide:10,ink:9,directional:9,pattern:9,spectral:9,'source-pattern':8,source:8,
                red:7,green:7,blue:7,plain:6,refined:6,pack:5,language:5,serial:5,basic:4};
            const budget = Math.floor(1500000/regions.length);
            const weights = new WeakMap();
            let bytes=0;
            item.capture = (canvas,stage) => {
                const wide=stage==='wide';
                if (wide ? canvas.width>232 || canvas.height>128 : canvas.width>512 || canvas.height>112) return;
                const repeat=item.inputs.some(v=>v.stage===stage);
                if (repeat && bytes>budget*.55) return;
                try {
                    let png=canvas.toDataURL('image/png').slice(22);
                    if (wide && png.length>budget*.35) {
                        const small=document.createElement('canvas');
                        small.width=Math.max(64,Math.floor(canvas.width*Math.sqrt(budget*.31/png.length)));
                        small.height=Math.round(canvas.height*small.width/canvas.width);
                        small.getContext('2d').drawImage(canvas,0,0,small.width,small.height);
                        png=small.toDataURL('image/png').slice(22);
                    }
                    if (png.length>budget || png.length>(wide?168000:stage.startsWith('source')?112000:64000)) return;
                    const weight=repeat?0:priorities[stage]??2;
                    const entry={stage,png};
                    weights.set(entry,weight);
                    bytes+=png.length;
                    item.inputs.push(entry);
                    while (bytes>budget || item.inputs.length>48) {
                        const lowest=item.inputs.reduce((a,b)=>weights.get(a)<weights.get(b)?a:b);
                        item.inputs.splice(item.inputs.indexOf(lowest),1);
                        bytes-=lowest.png.length;
                    }
                    return entry;
                } catch { /* 진단 수집 실패가 판독을 중단하지 않게 한다. */ }
            };
            return item;
        });
        const choice = value => value ? {rank:value.index+1,number:value.number} : null;
        const warn = () => {
            if (!warned) root.showToast?.('로컬 OCR 진단 기록을 저장하지 못했습니다.', 'toast-warn');
            warned = true;
        };
        function save(stage) {
            if (!registrationActive(owner) || owner.diagnostics?.id !== id) return;
            const cards = regions.map((region,i) => {
                const {inputs,capture,...item} = items[i];
                if (seq===0) item.inputs=inputs;
                if (stage === 'failed') return item;
                const review = region.numberReview;
                return {...item,readings:region.photoNumbers,
                    candidates:region.candidates.slice(0,3).map(c=>({cid:String(c.cid),name:c.cardName})),
                    catalog:review?.match ? (review.match.number ? 'matched' : 'ambiguous')
                        : review?.options ? 'unmatched' : 'unavailable',
                    match:choice(review?.match),
                    shape:review?.suggestion ? 'suggested' : review?.shapeError ? 'error'
                        : review?.suggestion === null ? 'none' : review?.options?.length ? 'pending' : 'skipped',
                    suggestion:choice(review?.suggestion),
                    manual:region.status === 'manual',
                    selected:{cid:region.selected?.cid,number:region.selected?.printingNumber}};
            });
            const body = JSON.stringify({id,seq:++seq,stage,cards});
            const send = () => root.fetch('/__local/photo-ocr',{method:'POST',credentials:'omit',redirect:'error',mode:'same-origin',
                headers:{'Content-Type':'application/json'},body,keepalive:body.length<12000 && stage==='finished'})
                .then(response=>{if (response.status!==204) warn();}).catch(warn);
            pending = pending.then(send);
        }
        return {id,items,save};
    }

    async function analyze() {
        if (!registrationActive(state)) return;
        if (!state.image || state.busy) return;
        if (!state.regions.length) {
            if (typeof showToast === 'function') showToast(msg`분석할 영역을 하나 이상 추가해주세요.`, 'toast-warn');
            return;
        }
        const owner = state;
        const revision = owner.revision;
        const isCurrent = () => revision === owner.revision && registrationActive(owner);
        owner.analysisFailed = false;
        owner.busy = true; render();
        try {
            const regions = sortRegionsReadingOrder(owner.regions);
            if (owner.samplePhoto) {
                await new Promise(resolve => setTimeout(resolve, 1300));
                if (!isCurrent()) return;
                owner.regions = regions;
                applySampleMatches(owner);
                return;
            }
            owner.diagnostics = startDiagnostics(owner, regions);
            const controller = new AbortController();
            owner.ocrController = controller;
            const ocr = owner.purpose === 'register' && root.PhotoCardOCR
                ? root.PhotoCardOCR.recognize(owner.image, regions.map(regionPolygon), controller.signal, owner.diagnostics?.items).catch(() => [])
                : [];
            const searchCrops = regions.map(region => CARD_ART_CROPS.map(pattern => cropArtwork(owner.image, region, pattern)));
            const images = searchCrops.flat();
            const analyzedRegions = [];
            for (let offset = 0; offset < images.length; offset += ANALYSIS_BATCH_SIZE) {
                const response = await callApi('searchCardByImage', {}, {
                    images: images.slice(offset, offset + ANALYSIS_BATCH_SIZE),
                    maxResults: 5,
                });
                if (!isCurrent()) return;
                if (!response?.success) throw new Error(response?.message || msg`사진 분석에 실패했습니다.`);
                if (!Array.isArray(response.regions)) throw new Error(msg`사진 검색 서버 응답을 확인해주세요.`);
                analyzedRegions.push(...response.regions);
            }
            const names = await root.AppBackend?.lookupPhotoCardNames?.(
                analyzedRegions.flatMap(region => (region?.matches || []).slice(0, 5).map(candidate => candidate.cid).filter(Boolean)),
                owner.purpose
            ).catch(() => undefined);
            if (!isCurrent()) return;
            const candidatesByRegion = [];
            for (let regionIndex = 0; regionIndex < regions.length; regionIndex++) {
                const candidates = (analyzedRegions[regionIndex]?.matches || []).slice(0, 5);
                await Promise.all(candidates.map(async candidate => {
                    if (!candidate.cid) return;
                    candidate.cardName = names ? names.get(String(candidate.cid)) || candidate.cardName || `CID ${candidate.cid}`
                        : await candidateName(candidate.cid, candidate.cardName);
                }));
                if (!isCurrent()) return;
                candidatesByRegion.push(candidates);
            }
            const readings = await ocr;
            if (!isCurrent()) return;
            const reviews = [];
            if (owner.purpose === 'register') {
                for (const [index,candidates] of candidatesByRegion.entries()) {
                    const review = await reviewNumbers(candidates,readings[index] || []);
                    reviews.push(review);
                    if (!isCurrent()) return;
                    // 진단 모드는 화면을 넘기지 않은 카드도 같은 기준으로 평가한다.
                    if (owner.diagnostics && review?.options?.length && root.PhotoCardOCR?.suggestNumber) {
                        try {
                            review.suggestion = await root.PhotoCardOCR.suggestNumber(owner.image,regionPolygon(regions[index]),
                                review.options,controller.signal,owner.diagnostics.items[index],readings[index]) || null;
                        } catch { review.shapeError = true; }
                        if (!isCurrent()) return;
                    }
                }
            }
            owner.regions = regions;
            regions.forEach((region, index) => {
                const candidates = candidatesByRegion[index];
                region.photoNumbers = readings[index] || [];
                region.numberReview = reviews[index];
                region.searchCrops = searchCrops[index];
                region.candidates = candidates;
                region.reviewed = false;
                if (candidates.length) {
                    region.selected = candidateSelection(region,region.numberReview?.match?.index ?? region.numberReview?.suggestion?.index ?? 0);
                    region.manualName = '';
                    region.status = 'matched';
                } else {
                    region.selected = null;
                    region.status = 'manual';
                }
            });
            if (!owner.selectedId) owner.selectedId = owner.regions[0]?.id || null;
            owner.diagnostics?.save('analyzed');
        } catch (error) {
            if (isCurrent()) {
                owner.analysisFailed = true;
                owner.diagnostics?.save('failed');
                if (state === owner && typeof showToast === 'function') showToast(error.message, 'toast-error');
            }
        } finally {
            if (isCurrent()) {
                owner.ocrController?.abort();
                owner.busy = false;
                if (state === owner) render();
            }
        }
    }

    function selectCandidate(region, button) {
        const host = state.root;
        const previousOptions = host.querySelector('.photo-editor-content');
        const top = previousOptions?.scrollTop || 0, left = previousOptions?.scrollLeft || 0;
        region.selected = candidateSelection(region,Number(button.dataset.candidate));
        if (region.numberReview) region.numberReview.userSelected = true;
        region.manualSelectionRequest = null;
        region.manualName = ''; region.status = 'matched'; state.diagnostics?.save('review'); render();
        const content = host.querySelector('.photo-editor-content');
        content?.scrollTo({ top, left, behavior: 'instant' });
        const row = host.querySelector(`[data-candidate="${button.dataset.candidate}"]`)?.closest('.photo-candidate-row');
        focusCandidateNextAction(host, row);
    }

    async function showNumberReview(host,region) {
        const owner = state;
        owner.suggestionController?.abort();
        const review = region.numberReview;
        if (!review || region.status === 'manual') return;
        const panel = host.querySelector('.photo-candidate-content');
        const slot = document.createElement('div');
        slot.className = 'photo-number-review';
        slot.setAttribute('aria-live','polite');
        if (review.match) {
            if (!region.selected?.printingNumber) return;
            slot.textContent = msg`수록 번호` + ' ' + region.selected.printingNumber;
            panel.append(slot);
            return;
        }
        if (!review.options?.length || !root.PhotoCardOCR?.suggestNumber) return;
        panel.append(slot);
        if (review.suggestion === undefined) {
            const controller = new AbortController();
            owner.suggestionController = controller;
            slot.textContent = msg`추천 번호 확인 중…`;
            try {
                const suggestion = await root.PhotoCardOCR.suggestNumber(owner.image,regionPolygon(region),review.options,controller.signal,
                    owner.diagnostics?.items[owner.regions.indexOf(region)],region.photoNumbers);
                if (controller.signal.aborted || !slot.isConnected || region.numberReview !== review) return;
                review.suggestion = suggestion || null;
                if (suggestion && region.status === 'matched' && !region.manualSelectionRequest) {
                    if (!review.userSelected) region.selected = candidateSelection(region,suggestion.index);
                    owner.diagnostics?.save('review');
                    render();
                    return;
                }
                owner.diagnostics?.save('review');
            } catch {
                if (!controller.signal.aborted && region.numberReview === review) {
                    review.shapeError = true;
                    owner.diagnostics?.save('review');
                }
                slot.remove();
                return;
            }
        }
        if (!review.suggestion) { slot.remove(); return; }
        const {index,number} = review.suggestion;
        const applied = region.selected?.printingNumber === number;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ui-button ui-button--text color-text-001';
        button.dataset.photoNumber = number;
        button.setAttribute('aria-pressed',String(applied));
        const name = document.createElement('span');
        name.textContent = region.candidates[index].cardName;
        button.append(name,document.createTextNode(msg`추천 번호` + ' ' + number + ' ' + (applied ? msg`취소` : msg`적용`)));
        button.onclick = () => {
            if (applied) {
                region.selected = review.previousSelection;
            } else {
                review.previousSelection = region.selected;
                region.selected = {...candidateSelection(region,index),printingNumber:number};
            }
            region.manualSelectionRequest = null;
            state.diagnostics?.save('review');
            render();
            host.querySelector('[data-photo-number]')?.focus({preventScroll:true});
        };
        slot.replaceChildren(button);
    }

    function focusCandidateNextAction(host, row) {
        const target = row?.querySelector('[data-region-next]:enabled')
            || host.querySelector('.mobile-photo-footer-navigation [data-region-next]:enabled')
            || host.querySelector(':is([data-search-selected], [data-finish]):enabled')
            || host.querySelector('[data-photo-reset-manual], .photo-editor-content [tabindex="0"], .photo-editor-content [data-candidate]:not([tabindex="-1"])');
        target?.focus();
    }

    function moveSelectedRegion(direction) {
        if (!state.regions.length) return;
        const current = Math.max(0, state.regions.findIndex(region => region.id === state.selectedId));
        const next = (current + direction + state.regions.length) % state.regions.length;
        state.selectedId = state.regions[next].id;
        render();
    }

    function regionNavigation(className = '', view = state) {
        if (view.regions.length <= 1) return '';
        return `<span class="photo-region-navigation ${className}"><button type="button" data-region-previous aria-label="${msg`이전 카드`}"><i class="material-icons">chevron_left</i></button><button type="button" data-region-next aria-label="${msg`다음 카드`}"><i class="material-icons">chevron_right</i></button></span>`;
    }

    function bindMobileScrollIndicator(element) {
        if (!element) return;
        let scrollFadeTimer = null;
        element.addEventListener('scroll', () => {
            element.classList.add('is-scrolling');
            clearTimeout(scrollFadeTimer);
            scrollFadeTimer = setTimeout(() => element.classList.remove('is-scrolling'), 650);
        }, { passive: true });
    }

    function closeManualNameSheet() {
        const sheet = document.getElementById('photo-manual-sheet');
        if (!sheet) return;
        window.closeManagedSheet(sheet, { backdrop: sheet.querySelector('.photo-manual-backdrop') });
    }

    async function confirmManualSelection(region, candidate) {
        const name = candidate?.value?.trim();
        if (!name) return;
        const owner = state;
        const revision = owner.revision;
        const selection = {};
        region.manualSelectionRequest = selection;
        let metadata;
        if (candidate.cid) {
            try { metadata = await callApi('getCardMetadata', { cid: candidate.cid }); } catch (_) {}
        }
        if (state !== owner || revision !== owner.revision || region.manualSelectionRequest !== selection
            || !owner.regions.includes(region) || owner.selectedId !== region.id) return;
        const language = typeof extractLangData === 'function' ? extractLangData(metadata) : null;
        region.selected = candidate.cid ? { cid: String(candidate.cid), cardName: name, artworkSlot: language?.[1]?.[0] } : null;
        region.manualName = name;
        region.status = 'manual';
        owner.diagnostics?.save('review');
        region.reviewed = true;
        const focused = document.activeElement;
        const restoreFocus = owner.root?.contains(focused);
        const activeAction = restoreFocus && ['[data-search-selected]', '[data-finish]', '[data-previous]'].find(selector => focused.matches(selector));
        const scrollLeft = owner.root?.querySelector('.photo-editor-content')?.scrollLeft || 0;
        render();
        owner.root?.querySelector('.photo-editor-content')?.scrollTo({ left: scrollLeft, behavior: 'instant' });
        if (restoreFocus) {
            const host = owner.root;
            const target = (activeAction && host.querySelector(`${activeAction}:enabled`))
                || host.querySelector('[data-manual-name], [data-mobile-manual-option]');
            if (target) target.focus({ preventScroll: true });
            else focusCandidateNextAction(host, host.querySelector('.photo-ui-manual-result')?.closest('.photo-candidate-row'));
        }
    }

    function resetManualSelection(region, mobile) {
        region.manualSelectionRequest = null;
        region.selected = null;
        region.manualName = '';
        state.diagnostics?.save('review');
        render();
        const selector = mobile ? '[data-mobile-manual-option]' : '[data-manual-name]';
        state.root?.querySelector(selector)?.focus();
    }

    function openManualNameSheet(region) {
        let sheet = document.getElementById('photo-manual-sheet');
        if (!sheet) {
            sheet = document.createElement('div');
            sheet.id = 'photo-manual-sheet';
            sheet.className = 'photo-manual-sheet ui-overlay';
            sheet.dataset.sheetDisplay = 'css';
            sheet.hidden = true;
            sheet.setAttribute('role', 'dialog');
            sheet.setAttribute('aria-label', msg`카드 이름 직접 입력`);
            sheet.tabIndex = -1;
            sheet.innerHTML = '<div class="photo-manual-backdrop ui-overlay__backdrop color-surface-black" aria-hidden="true" hidden></div><section class="photo-manual-panel ui-overlay__panel ui-overlay--sheet color-surface-001 color-text-001 shape-rounded-lg shadow-mobile-sheet"><header class="ui-overlay__header"><h2 class="color-text-000">' + msg`카드 이름 직접 입력` + '</h2><button type="button" class="ui-button ui-button--text color-text-001" data-manual-close aria-label="' + msg`닫기` + '"><i class="material-icons" aria-hidden="true">close</i></button></header><div class="ui-overlay__body"><div class="photo-manual-illustration"><i class="material-icons" aria-hidden="true">edit</i></div><input class="photo-manual-input" type="text" aria-label="' + msg`카드 이름` + '" placeholder="' + msg`카드 이름 직접 입력` + '"></div><footer class="ui-overlay__footer"><button type="button" class="ui-button ui-button--text color-text-001" data-manual-cancel>' + msg`취소` + '</button><button type="button" class="ui-button color-theme shape-capsule" data-manual-confirm>' + msg`확인` + '</button></footer></section>';
            document.body.append(sheet);
            sheet.querySelector('.photo-manual-backdrop').onclick = closeManualNameSheet;
            sheet.querySelector('[data-manual-cancel]').onclick = closeManualNameSheet;
            sheet.querySelector('[data-manual-close]').onclick = closeManualNameSheet;
        }
        const input = sheet.querySelector('.photo-manual-input');
        input.value = region.manualName || '';
        const confirm = () => {
            const value = input.value.trim();
            if (!value) return;
            region.selected = null;
            region.manualName = value;
            region.status = 'manual';
            region.reviewed = true;
            closeManualNameSheet();
            render();
        };
        sheet.querySelector('[data-manual-confirm]').onclick = confirm;
        input.onkeydown = event => { if (event.key === 'Enter') confirm(); };
        window.openManagedSheet(sheet, { backdrop: sheet.querySelector('.photo-manual-backdrop'), initialFocus: input, onDismiss: closeManualNameSheet });
    }

    function returnToRegionSetup() {
        if (state.samplePhoto) state.phase = 'selecting';
        state.diagnostics = null;
        state.suggestionController?.abort();
        state.regions.forEach(region => Object.assign(region, {
            numberReview:null, photoNumbers:[],
            candidates: [], searchCrops: [], selected: null, manualName: '', manualSelectionRequest: null, status: 'unresolved', reviewed: false,
        }));
        state.selectedId = null; state.viewMode = 'all'; state.editDraft = null;
        state.editDirty = false;
        render();
    }

    function searchSelectedCandidate() {
        const region = state.regions.find(item => item.id === state.selectedId) || state.regions[0];
        if (!region?.selected?.cid) {
            if (typeof showToast === 'function') showToast(msg`검색할 카드 후보를 선택해주세요.`, 'toast-warn');
            return;
        }
        const cid = region.selected.cid;
        dismissPhotoSearch();
        renderTargetByCid(cid);
        // 카드 상세로 이동한 뒤에도 모바일 검색창이 그 위에 남지 않도록 닫습니다.
        if (document.getElementById('mobile-search-overlay')?.classList.contains('active')) {
            root.closeMobileSearch(true);
        }
    }

    function addRegion() {
        if (state.regions.length >= MAX_REGIONS) return;
        const offset = Math.min(.08, state.regions.length * .008);
        const region = makeRegion({ x: .29 + offset, y: .19 + offset, width: .42, height: .62, score: 0 }, 'manual');
        state.regions.push(region);
        beginRegionEdit(region);
    }

    function removeSelected() {
        if (state.regions.length <= 1) return;
        state.regions = state.regions.filter(region => region.id !== state.selectedId);
        state.selectedId = state.regions[0]?.id || null; render();
    }

    function bindRegionEditor(host) {
        const layer = host.querySelector('.photo-image-layer');
        const overlay = host.querySelector('.photo-region-edit-overlay');
        if (!layer || !overlay || !state.editDraft) return;
        layer.querySelectorAll('[data-handle]').forEach(handle => {
            handle.addEventListener('pointerdown', event => {
                event.preventDefault();
                const index = Number(handle.dataset.handle);
                const initialRect = layer.getBoundingClientRect();
                const pointerOffset = {
                    x: initialRect.left + state.editDraft[index].x * initialRect.width - event.clientX,
                    y: initialRect.top + state.editDraft[index].y * initialRect.height - event.clientY,
                };
                handle.setPointerCapture(event.pointerId);
                const move = moveEvent => {
                    const rect = layer.getBoundingClientRect();
                    state.editDraft[index] = {
                        x: clamp((moveEvent.clientX + pointerOffset.x - rect.left) / rect.width),
                        y: clamp((moveEvent.clientY + pointerOffset.y - rect.top) / rect.height),
                    };
                    state.editDirty = true;
                    const polygon = overlay.querySelector('polygon');
                    polygon?.setAttribute('points', state.editDraft.map(point => `${point.x * 1000},${point.y * 1000}`).join(' '));
                    handle.style.left = `${state.editDraft[index].x * 100}%`;
                    handle.style.top = `${state.editDraft[index].y * 100}%`;
                    host.querySelector('[data-cancel-edit]')?.removeAttribute('disabled');
                    host.querySelector('[data-confirm-edit]')?.removeAttribute('disabled');
                    host.querySelector('[data-analyze]')?.setAttribute('disabled', '');
                    const previewRect = layer.closest('.photo-preview')?.getBoundingClientRect();
                    const safeZone = document.documentElement.classList.contains('is-mobile-device') ? 40 : 28;
                    if (previewRect && (moveEvent.clientX <= previewRect.left + safeZone
                        || moveEvent.clientX >= previewRect.right - safeZone
                        || moveEvent.clientY <= previewRect.top + safeZone
                        || moveEvent.clientY >= previewRect.bottom - safeZone)) {
                        const currentWidth = (layer.getBoundingClientRect().width / previewRect.width) * 100;
                        layer.style.cssText = previewLayerStyle(state.regions.find(region => region.id === state.selectedId), currentWidth);
                    }
                };
                const end = () => {
                    layer.style.cssText = previewLayerStyle(state.regions.find(region => region.id === state.selectedId));
                    handle.removeEventListener('pointermove', move);
                    handle.removeEventListener('pointerup', end);
                    handle.removeEventListener('pointercancel', end);
                };
                handle.addEventListener('pointermove', move);
                handle.addEventListener('pointerup', end);
                handle.addEventListener('pointercancel', end);
            });
        });
    }

    async function finishRegistration() {
        const accountId = state.accountId;
        if (state.purpose === 'register' && !registrationActive(state)) return;
        const accountChanged = () => accountId && accountId !== UserStore.user?.uid;
        const resolved = state.regions.map(region => region.selected || (region.manualName.trim() ? { cardName: region.manualName.trim(), ciid: 1 } : null));
        if (resolved.some(item => !item)) { showToast(msg`모든 영역의 카드 이름을 확정해주세요.`, 'toast-warn'); return; }
        const mobile = document.documentElement.classList.contains('is-mobile-device');
        const list = document.getElementById(`${mobile ? 'mobile' : 'desktop'}-cards-list-general`);
        if (!list) return;
        const cardClass = mobile ? '.mobile-info-card[data-index]' : '.desktop-info-card[data-index]';
        const lastRow = [...list.querySelectorAll(cardClass)].at(-1);
        const lastRowIsEmpty = lastRow && Array.from(lastRow.querySelectorAll('[data-field]')).every(input => {
            const value = input.dataset.raw || input.value;
            return !String(value || '').trim();
        });
        const prepared = resolved.map((item, index) => {
            const row = index === 0 && lastRowIsEmpty
                ? lastRow
                : (mobile ? mobileAddEntry('add') : desktopAddEntry('add'));
            const nameInput = row?.querySelector('[data-field="name"]');
            if (nameInput) nameInput.value = item.cardName;
            const region = state.regions[index];
            const reviewed = region.numberReview && region.status !== 'manual';
            const photoNumbers = reviewed ? (item.printingNumber ? [item.printingNumber] : []) : region.photoNumbers;
            return { item, row, nameInput, photoNumbers, reviewed };
        });
        state.diagnostics?.save('finished');
        closeRegistrationSheet();
        await Promise.allSettled(prepared.map(async ({ item, row, nameInput, photoNumbers, reviewed }) => {
            if (!row || !nameInput) return;
            const number = ((!reviewed && item.artworkKey) || photoNumbers?.length)
                ? await root.AppBackend?.photoPrintingNumber?.(item, photoNumbers) : null;
            if (accountChanged() || !row.isConnected || nameInput.value !== item.cardName) return;
            await fetchCardByName(nameInput, true, item.cid, false, number);
            if (accountChanged() || !row.isConnected || !nameInput.value.trim()) return;
            const fields = getActiveContainer(nameInput);
            const illustration = fields.querySelector('[data-field="illust"]');
            if (illustration && (item.artworkSlot || item.ciid) && root.AppBackend?.applyPhotoIllustration) {
                root.AppBackend.applyPhotoIllustration(illustration,item, Boolean(number && photoNumbers?.length));
            } else if (illustration && item.artworkSlot) {
                const options = JSON.parse(illustration.closest('.custom-select-wrapper')?.dataset.options || '[]');
                if (options.some(option => String(option.val) === String(item.artworkSlot))) {
                    setIllustrationValue(illustration, String(item.artworkSlot));
                    root.AppBackend?.onSelectionChange?.(illustration);
                }
            } else if (illustration && item.ciid) {
                setIllustrationValue(illustration, String(item.ciid));
                illustration.dataset.raw = String(item.ciid);
            }
            // 이름 조회가 수량을 초기화하므로 판본 선택을 마친 뒤 빈 수량만 채운다.
            const qty = fields.querySelector('[data-field="qty"]');
            if (qty && !qty.value) qty.value = '1';
        }));
        if (mobile && typeof root.renderMobileCards === 'function') root.renderMobileCards();
    }

    function render() {
        renderPicker(state);
    }

    function renderPicker(view, readOnly = false) {
        const host = view.root;
        if (!host) return;
        const ui = root.PhotoCardUI;
        const mobileLayout = document.documentElement.classList.contains('is-mobile-device');
        const previous = ui?.beforeRender(host);
        const sampleRegistration = view.purpose === 'register' && root.AppBackend?.capabilities?.samplePhotoRegistration;
        const onFile = sampleRegistration ? null
            : file => void readFile(file).catch(error => showToast(error.message, 'toast-error'));
        const applyPresentation = () => {
            if (ui) ui.afterRender(host, previous, { mobile: mobileLayout, failed: view.analysisFailed, busy: view.busy, onFile });
            else syncDesktopPanelHeight();
        };
        host.classList.toggle('photo-card-ui', Boolean(ui));
        if (view.phase === 'detecting' || view.busy) {
            host.innerHTML = `<div class="photo-detection-loading" role="status" aria-live="polite"><div class="photo-detection-spinner"></div><strong>${view.busy ? (view.purpose === 'register' ? msg`카드와 수록 번호를 확인하고 있습니다` : msg`일러스트를 비교하고 있습니다`) : msg`사진에서 카드 영역을 찾고 있습니다`}</strong><span>${msg`분석이 완료되면 카드 후보를 표시합니다.`}</span></div>`;
            if (ui) ui.arrangeRegionEditor(host, mobileLayout);
            applyPresentation();
            return;
        }
        if (!view.image) {
            host.innerHTML = `
                <div class="photo-upload-panel">
                    <i class="material-icons" aria-hidden="true">add_photo_alternate</i>
                    <strong>${msg`카드가 보이는 사진을 추가하세요`}</strong>
                    <span>${msg`한 장에서 여러 카드를 인식할 수 있습니다.`}</span>
                    <button type="button" class="ui-button color-theme shape-capsule">${sampleRegistration ? msg`예시 불러오기` : msg`이미지 업로드`}</button>
                    ${sampleRegistration ? '' : '<input type="file" accept="image/*" data-photo-file hidden>'}
                </div>`;
            const input = host.querySelector('[data-photo-file]');
            host.querySelector('button').onclick = sampleRegistration ? () => void loadSamplePhoto(view) : () => input.click();
            if (input) input.onchange = () => {
                const file = input.files[0];
                if (file) onFile(file);
            };
            if (ui) ui.arrangeRegionEditor(host, mobileLayout);
            applyPresentation();
            return;
        }
        const selected = view.regions.find(region => region.id === view.selectedId) || view.regions[0];
        const regionSetupPhase = view.samplePhoto ? view.phase === 'selecting' : !view.regions.some(region => region.searchCrops?.length);
        if (regionSetupPhase) {
            const editing = view.viewMode === 'edit' && Boolean(view.regions.find(region => region.id === view.selectedId));
            const thumbnails = view.regions.map((region, index) => `<div class="photo-region-thumb-item${region.id === view.selectedId ? ' selected' : ''}"><button type="button" class="photo-region-thumb" data-edit-region="${region.id}" aria-label="${msg`${index + 1}번 영역 편집`}"><img src="${regionThumbnail(region, view)}" alt=""></button><button type="button" class="photo-region-thumb-remove" data-remove-region-id="${region.id}" aria-label="${msg`${index + 1}번 영역 제거`}"><i class="material-icons">close</i></button></div>`).join('');
            const preview = renderPreview(editing, null, view);
            const editOverlayActions = editing ? `<div class="photo-region-edit-overlay-actions"><button type="button" data-show-all aria-label="${msg`전체 보기`}"><i class="material-icons">fullscreen</i></button><button type="button" data-cancel-edit aria-label="${msg`되돌리기`}" ${view.editDirty ? '' : 'disabled'}><i class="material-icons">undo</i></button><button type="button" data-confirm-edit aria-label="${msg`저장`}" ${view.editDirty ? '' : 'disabled'}><i class="material-icons">check</i></button></div>` : '';
            const addRegionButton = `<button type="button" class="photo-region-add" data-add-region ${view.regions.length >= MAX_REGIONS ? 'disabled' : ''}><i class="material-icons">add</i><span>${msg`추가하기`}</span></button>`;
            const regionSetup = `<div class="photo-region-setup"><div class="photo-region-grid-scroll"><div class="photo-region-grid">${addRegionButton}${thumbnails}</div></div></div>`;
            const setupActions = `<div class="photo-analysis-actions"><button type="button" class="btn-flat photo-image-select" data-replace>${msg`이미지 변경`}</button><button type="button" class="photo-analysis-action-button" data-analyze ${view.regions.length && !view.editDirty ? '' : 'disabled'}>${view.purpose === 'register' ? msg`분석` : msg`분석 시작`}</button></div>`;
            const desktopSetupMarkup = `<div class="photo-analysis-layout photo-region-setup-layout desktop-photo-full-footer"><div class="photo-analysis-left">${preview}${editOverlayActions}</div><section class="photo-candidate-panel">${regionSetup}</section>${setupActions}</div>`;
            const mobileSetupMarkup = `<div class="photo-analysis-layout photo-region-setup-layout mobile-photo-region-setup"><div class="photo-analysis-left">${preview}${editOverlayActions}</div><section class="photo-candidate-panel">${regionSetup}${setupActions}</section></div>`;
            host.innerHTML = mobileLayout ? mobileSetupMarkup : desktopSetupMarkup;
            ui?.arrangeRegionEditor(host, mobileLayout);
            if (readOnly) return applyPresentation();
            host.querySelector('[data-show-all]')?.addEventListener('click', showAllRegions);
            host.querySelectorAll('[data-region-id]').forEach(button => button.onclick = () => {
                const region = view.regions.find(item => item.id === button.dataset.regionId);
                if (region) beginRegionEdit(region);
            });
            host.querySelectorAll('[data-edit-region]').forEach(button => button.onclick = () => {
                const region = view.regions.find(item => item.id === button.dataset.editRegion);
                const scroll = host.querySelector('.photo-region-grid-scroll');
                const scrollPosition = { left: scroll?.scrollLeft || 0, top: scroll?.scrollTop || 0 };
                if (region) beginRegionEdit(region, scrollPosition);
            });
            host.querySelectorAll('[data-remove-region-id]').forEach(button => button.onclick = event => {
                event.stopPropagation(); removeRegion(button.dataset.removeRegionId);
            });
            host.querySelector('[data-add-region]').onclick = addRegion;
            host.querySelector('[data-replace]').onclick = resetPhoto;
            host.querySelector('[data-analyze]').onclick = analyze;
            host.querySelector('[data-cancel-edit]')?.addEventListener('click', cancelRegionEdit);
            host.querySelector('[data-confirm-edit]')?.addEventListener('click', confirmRegionEdit);
            if (mobileLayout) bindMobileScrollIndicator(host.querySelector('.photo-region-grid-scroll'));
            bindRegionEditor(host);
            applyPresentation();
            return;
        }
        selected.reviewed = true;
        const isSearch = view.purpose === 'search';
        const visibleCandidates = selected.candidates.slice(0, isSearch ? 4 : 3);
        const noSearchCandidates = isSearch && !visibleCandidates.length
            ? '<p class="photo-candidate-empty color-text-001" role="status">' + msg`카드 후보를 찾지 못했습니다.` + '</p>' : '';
        // 화면 순서만 변경하고 번호 대조와 일러스트에 쓰는 Draw2 인덱스는 보존한다.
        const priority = isSearch ? undefined : selected.numberReview?.match?.index ?? selected.numberReview?.suggestion?.index;
        const order = visibleCandidates.map((_,index) => index);
        if (priority > 0 && priority < order.length) order.unshift(...order.splice(priority,1));
        const candidates = order.map(index => {
            const candidate = visibleCandidates[index];
            const candidateSelected = candidate.artworkKey
                ? selected.selected?.artworkKey === candidate.artworkKey
                : !selected.selected?.artworkKey && selected.selected?.cid === String(candidate.cid)
                    && selected.selected.passcode === candidate.passcode;
            return `<div class="photo-candidate-row"><button type="button" class="photo-candidate${candidateSelected ? ' selected' : ''}" data-candidate="${index}"${candidateSelected ? ' tabindex="-1"' : ''}><span class="photo-candidate-image" ${candidate.cid ? `data-cid="${candidate.cid}" data-ciid="${candidate.ciid}"` : ''}></span><strong class="photo-ui-candidate-name">${escapeHTML(candidate.cardName)}</strong></button>${!mobileLayout && candidateSelected ? regionNavigation('photo-candidate-navigation', view) : ''}</div>`;
        }).join('');
        const manualSelected = selected.status === 'manual';
        const manualCandidate = `<div class="photo-candidate-row"><div class="photo-candidate photo-manual-candidate${manualSelected ? ' selected' : ''}" data-manual-option role="button" tabindex="${manualSelected ? -1 : 0}"><span class="photo-candidate-image"><i class="material-icons">edit</i></span><span><input type="text" class="photo-manual-name browser-default" data-manual-name placeholder="${msg`직접 입력`}" value="${escapeHTML(selected.manualName)}" ${manualSelected ? '' : 'readonly aria-disabled="true"'}><small>${msg`선택지에 없는 경우 사용하세요.`}</small></span></div>${manualSelected ? regionNavigation('photo-candidate-navigation', view) : ''}</div>`;
        const candidateTitle = msg`${view.regions.indexOf(selected) + 1}번 카드`;
        const headingNavigation = view.regions.length > 1
            ? `<button type="button" class="photo-region-heading-nav" data-region-previous aria-label="${msg`이전 카드`}"><i class="material-icons">chevron_left</i></button><h6>${candidateTitle}</h6><button type="button" class="photo-region-heading-nav" data-region-next aria-label="${msg`다음 카드`}"><i class="material-icons">chevron_right</i></button>`
            : `<h6>${candidateTitle}</h6>`;
        const desktopCandidateList = `<div class="photo-candidate-content"><div class="photo-candidate-heading">${headingNavigation}</div><div class="photo-editor-content">${candidates}${isSearch ? noSearchCandidates : manualCandidate}</div></div>`;
        const mobileManualCandidate = `<div class="photo-candidate-row"><button type="button" class="photo-candidate photo-manual-candidate${manualSelected ? ' selected' : ''}" data-mobile-manual-option><span class="photo-candidate-image"><i class="material-icons">edit</i></span><span class="photo-candidate-score">${msg`직접 입력`}</span></button></div>`;
        const mobileCandidateList = `<div class="photo-candidate-content mobile-photo-candidate-content"><div class="photo-editor-content">${candidates}${isSearch ? noSearchCandidates : mobileManualCandidate}</div></div>`;
        const editor = mobileLayout
            ? mobileCandidateList
            : desktopCandidateList;
        const leftContent = renderPreview(false, selected, view);
        const allRegionsResolved = view.regions.every(region => region.selected || region.manualName.trim());
        const selectionPrimary = isSearch
            ? `<button type="button" class="photo-analysis-action-button" data-search-selected ${selected.selected?.cid ? '' : 'disabled'}>${msg`검색`}</button>`
            : `<button type="button" class="photo-analysis-action-button" data-finish ${allRegionsResolved ? '' : 'disabled'}>${msg`등록 정보 작성`}</button>`;
        const desktopSelectionActions = `<button type="button" class="btn-flat" data-previous>${msg`이전`}</button>${selectionPrimary}`;
        const selectedRegionNumber = view.regions.indexOf(selected) + 1;
        const mobileRegionNavigation = `<div class="mobile-photo-footer-navigation"><button type="button" data-region-previous aria-label="${msg`이전 카드`}" ${view.regions.length > 1 ? '' : 'disabled'}><i class="material-icons">chevron_left</i></button><span>${selectedRegionNumber} / ${view.regions.length}</span><button type="button" data-region-next aria-label="${msg`다음 카드`}" ${view.regions.length > 1 ? '' : 'disabled'}><i class="material-icons">chevron_right</i></button></div>`;
        const mobileSelectionActions = `<button type="button" class="btn-flat mobile-photo-previous" data-previous>${msg`이전`}</button>${mobileRegionNavigation}<div class="mobile-photo-primary-action">${selectionPrimary}</div>`;
        const selectionActions = mobileLayout ? mobileSelectionActions : desktopSelectionActions;
        const desktopSelectionMarkup = `<div class="photo-analysis-layout photo-candidate-layout desktop-photo-full-footer"><div class="photo-analysis-left">${leftContent}</div><section class="photo-candidate-panel">${editor}</section><div class="photo-analysis-actions">${selectionActions}</div></div>`;
        const mobileSelectionMarkup = `<div class="photo-analysis-layout photo-candidate-layout mobile-photo-candidate-layout"><div class="photo-analysis-left">${leftContent}</div><section class="photo-candidate-panel">${editor}<div class="photo-analysis-actions">${selectionActions}</div></section></div>`;
        host.innerHTML = mobileLayout ? mobileSelectionMarkup : desktopSelectionMarkup;
        if (!isSearch && !readOnly) void showNumberReview(host,selected);
        if (ui) {
            ui.arrangeRegionEditor(host, mobileLayout);
            ui.prepareCandidates(host, selected, view.regions, mobileLayout);
        }
        host.querySelectorAll('.photo-candidate-image[data-cid]').forEach(holder => {
            const { artworkKey, url } = visibleCandidates[Number(holder.closest('[data-candidate]').dataset.candidate)];
            const options = { artworkKey, photoRegistration: !isSearch };
            const image = view.samplePhoto ? Promise.resolve({url}) :
                root.IllustrationImages?.preload(holder.dataset.cid, holder.dataset.ciid || 1, options);
            image?.then(result => {
                if (!result.url || !holder.isConnected) return;
                const img = new Image();
                if (globalThis.ArtworkAccess) globalThis.ArtworkAccess.assign(img, result.url);
                else img.src = result.url;
                img.alt = '';
                holder.append(img);
            });
        });
        if (readOnly) return applyPresentation();
        host.querySelector('[data-add-region]')?.addEventListener('click', addRegion);
        host.querySelector('[data-remove-region]')?.addEventListener('click', removeSelected);
        host.querySelector('[data-replace]')?.addEventListener('click', resetPhoto);
        host.querySelector('[data-analyze]')?.addEventListener('click', analyze);
        host.querySelector('[data-previous]')?.addEventListener('click', returnToRegionSetup);
        host.querySelector('[data-search-selected]')?.addEventListener('click', searchSelectedCandidate);
        const manualOption = host.querySelector('[data-manual-option]');
        if (manualOption) {
            const activateManual = event => {
                if (manualSelected && event?.target?.closest('[data-manual-name]')) return;
                selected.selected = null; selected.status = 'manual'; render();
                host.querySelector('[data-manual-name]')?.focus();
            };
            manualOption.addEventListener('click', activateManual);
            manualOption.addEventListener('keydown', event => {
                if (manualSelected && event.target.closest('[data-manual-name]')) return;
                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activateManual(event); }
            });
        }
        host.querySelector('[data-mobile-manual-option]')?.addEventListener('click', event => {
            if (ui && typeof openSheetInputOverlay === 'function') {
                openSheetInputOverlay('photo-name', event.currentTarget, msg`카드 이름 직접 입력`, selected.manualName,
                    (value, candidate) => void confirmManualSelection(selected, candidate ?? { value }));
            } else {
                openManualNameSheet(selected);
            }
        });
        host.querySelector('[data-photo-reset-manual]')?.addEventListener('click', () => resetManualSelection(selected, mobileLayout));
        const manual = host.querySelector('[data-manual-name]');
        if (manual) {
            manual.oninput = () => {
                selected.manualSelectionRequest = null;
                selected.manualName = manual.value; selected.status = 'manual';
                const primary = host.querySelector('[data-finish]');
                if (primary) primary.disabled = !view.regions.every(region => region.selected || region.manualName.trim());
            };
            if (ui) ui.bindManualName(manual, candidate => void confirmManualSelection(selected, candidate));
        }
        host.querySelectorAll('[data-candidate]').forEach(button => button.onclick = () => selectCandidate(selected,button));
        host.querySelectorAll('[data-region-previous]').forEach(button => button.onclick = event => {
            event.preventDefault(); event.stopPropagation(); moveSelectedRegion(-1);
        });
        host.querySelectorAll('[data-region-next]').forEach(button => button.onclick = event => {
            event.preventDefault(); event.stopPropagation(); moveSelectedRegion(1);
        });
        host.querySelector('[data-finish]')?.addEventListener('click', finishRegistration);
        applyPresentation();
    }

    function requireRegistrationLogin() {
        if (root.AppBackend?.restoringSession || root.AppBackend?.initialAuthPending) {
            root.showToast?.(msg`로그인 상태를 확인하고 있습니다.`, 'toast-warn');
            return false;
        }
        if (root.checkAuthBeforeAction?.() !== true) return false;
        if (!root.AppBackend?.capabilities?.photoRegistration && !root.AppBackend?.capabilities?.samplePhotoRegistration) {
            root.showToast?.(msg`사진 등록은 로그인 후 이용할 수 있습니다.`, 'toast-warn');
            return false;
        }
        return Boolean(UserStore.user?.uid);
    }

    function registrationActive(owner) {
        return owner.purpose !== 'register' || Boolean(owner.accountId && owner.accountId === UserStore.user?.uid);
    }

    function openPicker(purpose, host) {
        if (purpose === 'register' && !requireRegistrationLogin()) return;
        mountPicker(purpose, host);
    }

    function mountPicker(purpose, host) {
        if (purpose === 'register') states.register.accountId = UserStore.user.uid;
        state = states[purpose] || states.search;
        state.root = host;
        if (!state.image && state.phase !== 'detecting') state.phase = 'upload';
        syncSearchControls();
        render();
    }

    function resetPhoto() {
        root.closePhotoNameInput?.();
        state.ocrController?.abort();
        state.suggestionController?.abort();
        state.diagnostics = null;
        state.revision++; state.image = null; state.pixels = null; state.file = null;
        state.samplePhoto = null;
        state.regions = []; state.busy = false; state.phase = 'upload'; state.analysisFailed = false;
        state.viewMode = 'all'; state.editDraft = null; state.editDirty = false; state.searchUiSuspended = false;
        if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
        state.objectUrl = ''; syncSearchControls(); render();
    }

    function hasSearchPhoto() {
        const searchState = states.search;
        return Boolean(searchState.image || searchState.file || searchState.phase === 'detecting' || searchState.busy);
    }

    function syncSearchControls() {
        const active = hasSearchPhoto() && !states.search.searchUiSuspended;
        const desktopInput = document.getElementById('card-search');
        const mobileInput = document.getElementById('mobile-card-search');
        const desktopButton = document.getElementById('desktop-photo-search-btn');
        const mobileButton = document.getElementById('mobile-photo-search-btn');
        const wrapper = document.getElementById('search-wrapper');
        if (desktopInput) desktopInput.disabled = active;
        // 검색바 버튼의 표시 상태만 동기화한다. 사진 검색 패널은 변경하지 않는다.
        const clearButton = document.getElementById('clear-btn');
        if (clearButton) clearButton.hidden = active || !desktopInput?.value;
        if (mobileInput) mobileInput.disabled = active;
        wrapper?.classList.toggle('photo-image-active', active);
        for (const button of [desktopButton, mobileButton]) {
            if (!button) continue;
            const icon = button.querySelector('.material-icons');
            if (icon) icon.textContent = button === mobileButton ? 'photo_camera' : (active ? 'cancel' : 'photo_camera');
            button.setAttribute('aria-label', active ? msg`사진 검색 닫기` : msg`사진으로 카드 검색`);
        }
        if (desktopButton) {
            const focused = document.activeElement;
            desktopButton.hidden = !active && !(focused === desktopInput && !desktopInput?.value.trim())
                && !(focused === desktopButton && desktopButton.matches(':focus-visible'));
        }
    }

    function closePhotoSearch() {
        state = states.search;
        dismissPhotoSearch();
    }

    function hidePhotoSearchPreservingState() {
        state = states.search;
        const wrapper = document.getElementById('search-wrapper');
        const dropdown = document.getElementById('custom-dropdown');
        state.searchUiSuspended = true;
        closeDesktopInline();
        wrapper?.classList.remove('active', 'photo-search-open');
        wrapper?.style.setProperty('--dropdown-height', '0px');
        dropdown?.classList.remove('active');
        syncSearchControls();
    }

    function isDesktopPanelOpen() {
        const panel = document.getElementById('desktop-photo-search-panel');
        return Boolean(panel && !panel.hidden && document.getElementById('search-wrapper')?.classList.contains('photo-search-open'));
    }

    function dismissPhotoSearch() {
        state = states.search;
        const wrapper = document.getElementById('search-wrapper');
        const input = document.getElementById('card-search');
        input?.blur();
        if (wrapper) wrapper.dataset.suppressDropdownUntil = String(Date.now() + 500);
        resetPhoto();
        closeDesktopInline();
        closeManualNameSheet();
        const photoSheet = document.getElementById('photo-search-sheet');
        if (photoSheet) window.closeManagedSheet(photoSheet, { backdrop: photoSheet.querySelector('.photo-search-sheet-backdrop') });
        const dropdown = document.getElementById('custom-dropdown');
        wrapper?.classList.remove('active', 'photo-search-open');
        wrapper?.style.setProperty('--dropdown-height', '0px');
        dropdown?.classList.remove('active');
    }

    function syncDesktopPanelHeight() {
        const host = state.root;
        if (!host || (host.id !== 'desktop-photo-search-panel' && host.id !== 'photo-registration-root')) return;
        requestAnimationFrame(() => {
            if (!host.isConnected || host.hidden) return;
            const left = host.querySelector('.photo-analysis-left');
            if (!left) return;
            const layout = host.querySelector('.photo-analysis-layout');
            const preview = left.querySelector('.photo-preview');
            if (layout && preview) layout.style.setProperty('--photo-content-height', `${Math.ceil(preview.getBoundingClientRect().height)}px`);
        });
    }

    function keepDesktopPhotoPanelOpen() {
        if (state.root?.id !== 'desktop-photo-search-panel') return;
        const wrapper = document.getElementById('search-wrapper');
        const dropdown = document.getElementById('custom-dropdown');
        state.root.removeAttribute('hidden');
        wrapper?.classList.add('active', 'photo-search-open');
        wrapper?.style.removeProperty('--dropdown-height');
        dropdown?.classList.remove('active');
    }

    function openSearchSheet() {
        let sheet = document.getElementById('photo-search-sheet');
        if (!sheet) {
            sheet = document.createElement('div'); sheet.id = 'photo-search-sheet'; sheet.className = 'photo-search-sheet ui-overlay';
            sheet.setAttribute('role', 'dialog');
            sheet.setAttribute('aria-label', msg`사진 검색`);
            sheet.tabIndex = -1;
            sheet.dataset.sheetDisplay = 'css';
            sheet.hidden = true;
            sheet.innerHTML = '<div class="photo-search-sheet-backdrop ui-overlay__backdrop color-surface-black" aria-hidden="true" hidden></div><div class="photo-search-sheet-panel ui-overlay__panel ui-overlay--sheet color-surface-001 color-text-001 shape-rounded-lg shadow-mobile-sheet"><div class="ui-overlay__header"><h2 class="color-text-000">' + msg`사진 검색` + '</h2><button type="button" class="photo-sheet-close ui-button ui-button--text color-text-001" aria-label="' + msg`닫기` + '"><i class="material-icons" aria-hidden="true">close</i></button></div><div class="photo-search-sheet-content ui-overlay__body"></div></div>';
            document.body.append(sheet);
            sheet.querySelector('.photo-search-sheet-backdrop').onclick = closePhotoSearch;
            sheet.querySelector('.photo-sheet-close').onclick = closePhotoSearch;
        }
        openPicker('search', sheet.querySelector('.photo-search-sheet-content'));
        window.openManagedSheet(sheet, { backdrop: sheet.querySelector('.photo-search-sheet-backdrop'), onDismiss: closePhotoSearch });
    }

    function endRegistrationSession() {
        if (!states.register.accountId) return;
        const previous = state;
        closeRegistrationSheet(false);
        state = previous;
    }

    function closeRegistrationSheet(restoreFocus = true) {
        states.register.accountId = null;
        state = states.register;
        if (registrationInlineClose) {
            const onClose = registrationInlineClose;
            registrationInlineClose = null;
            root.PhotoCardUI?.dispose(state.root);
            state.root = null;
            resetPhoto();
            onClose(restoreFocus);
            return;
        }
        resetPhoto();
        closeManualNameSheet();
        const sheet = document.getElementById('photo-registration-sheet');
        if (sheet) window.closeManagedSheet(sheet, { backdrop: sheet.querySelector('.photo-search-sheet-backdrop') });
    }

    function openInlineRegistration(host, onClose) {
        if (!requireRegistrationLogin()) return;
        if (isDesktopPanelOpen()) hidePhotoSearchPreservingState();
        registrationInlineClose = onClose;
        mountPicker('register', host);
    }

    function closeInlineRegistration(restoreFocus = true) {
        if (registrationInlineClose) closeRegistrationSheet(restoreFocus);
    }

    function createRegistrationSheet() {
        const sheet = document.createElement('div');
        sheet.id = 'photo-registration-sheet';
        sheet.className = 'photo-search-sheet photo-registration-sheet ui-overlay';
        sheet.setAttribute('role', 'dialog');
        sheet.setAttribute('aria-label', msg`사진 등록`);
        sheet.tabIndex = -1;
        sheet.dataset.sheetDisplay = 'css';
        sheet.hidden = true;
        sheet.innerHTML = '<div class="photo-search-sheet-backdrop ui-overlay__backdrop color-surface-black" aria-hidden="true" hidden></div><div class="photo-search-sheet-panel ui-overlay__panel ui-overlay--sheet color-surface-001 color-text-001 shape-rounded-lg shadow-mobile-sheet"><div class="ui-overlay__header"><h2 class="color-text-000">' + msg`사진 등록` + '</h2><button type="button" class="photo-sheet-close ui-button ui-button--text color-text-001" aria-label="' + msg`닫기` + '"><i class="material-icons" aria-hidden="true">close</i></button></div><div class="photo-search-sheet-content ui-overlay__body"></div></div>';
        return sheet;
    }

    async function loadSamplePhoto(view) {
        if (state !== view || !registrationActive(view) || view.phase !== 'upload') return;
        const revision = ++view.revision;
        const current = () => view.revision === revision && registrationActive(view);
        view.phase = 'detecting';
        render();
        try {
            const {registrationPhoto} = await import('/demo/session.js');
            const [photo] = await Promise.all([
                registrationPhoto(UIStore.currentRegion),
                new Promise(resolve => setTimeout(resolve, 850)),
            ]);
            if (!current()) return;
            setSamplePhoto(view, photo, false);
            if (state === view) render();
        } catch {
            if (!current()) return;
            closeRegistrationSheet();
            root.showToast?.(msg`사진을 열 수 없습니다.`, 'toast-error');
        }
    }

    // 온보딩과 체험 등록 모두 저장된 검출·분류 결과를 사용한다.
    function setSamplePhoto(view, photo, review) {
        view.samplePhoto = photo;
        view.phase = 'selecting';
        view.image = photo.image;
        view.objectUrl = photo.image.src;
        view.selectedId = null;
        view.regions = photo.regions.map(({candidates, ...box}) => makeRegion(box, 'auto', view));
        if (review) applySampleMatches(view);
    }

    function applySampleMatches(view) {
        // 사용자가 편집한 영역은 가장 많이 겹치는 카드에 연결하고 빈 영역은 직접 입력으로 둔다.
        const photo = view.samplePhoto;
        view.phase = 'review';
        for (const region of view.regions) {
            let overlap = 0;
            region.candidates = [];
            for (const sample of photo.regions) {
                const score = iou(region, sample);
                if (score <= overlap) continue;
                overlap = score;
                region.candidates = sample.candidates;
            }
            region.selected = region.candidates.length ? candidateSelection(region, 0) : null;
            region.status = region.selected ? 'matched' : 'manual';
        }
        view.selectedId ||= (view.regions.find(r => r.selected?.cid === photo.selectedCid) || view.regions[0])?.id;
    }

    function renderRegistrationPreview(host, photo, review) {
        const view = createState('register');
        view.root = host;
        setSamplePhoto(view, photo, review);
        renderPicker(view, true);
    }

    function openRegistrationSheet() {
        if (!requireRegistrationLogin()) return;
        let sheet = document.getElementById('photo-registration-sheet');
        if (!sheet) {
            sheet = createRegistrationSheet();
            document.body.append(sheet);
            sheet.querySelector('.photo-search-sheet-backdrop').onclick = () => closeRegistrationSheet();
            sheet.querySelector('.photo-sheet-close').onclick = () => closeRegistrationSheet();
        }
        mountPicker('register', sheet.querySelector('.photo-search-sheet-content'));
        window.openManagedSheet(sheet, { backdrop: sheet.querySelector('.photo-search-sheet-backdrop'), onDismiss: closeRegistrationSheet });
    }

    function openDesktopInline() {
        const wrapper = document.getElementById('search-wrapper');
        const background = wrapper?.querySelector('.search-expansion-bg');
        const dropdown = document.getElementById('custom-dropdown');
        if (!wrapper || !background) return;
        closeInlineRegistration(false);
        state = states.search;
        state.searchUiSuspended = false;
        let panel = document.getElementById('desktop-photo-search-panel');
        if (!panel) {
            panel = document.createElement('div');
            panel.id = 'desktop-photo-search-panel';
            panel.className = 'desktop-photo-search-panel';
            panel.addEventListener('mousedown', event => {
                if (!event.target.closest('input')) event.preventDefault();
            });
            background.append(panel);
        }
        panel.removeAttribute('hidden');
        dropdown?.classList.remove('active');
        wrapper.classList.add('active', 'photo-search-open');
        wrapper.style.removeProperty('--dropdown-height');
        openPicker('search', panel);
    }

    function closeDesktopInline() {
        const wrapper = document.getElementById('search-wrapper');
        wrapper?.classList.remove('photo-search-open');
        const panel = document.getElementById('desktop-photo-search-panel');
        panel?.setAttribute('hidden', '');
    }

    function init() {
        // Load detection runtimes only after a photo is selected; login and
        // ordinary text search must not compete with WASM initialization.
        const desktopButton = document.getElementById('desktop-photo-search-btn');
        desktopButton?.addEventListener('mousedown', event => event.preventDefault());
        desktopButton?.addEventListener('blur', () => queueMicrotask(syncSearchControls));
        desktopButton?.addEventListener('click', () => {
            if (hasSearchPhoto() && isDesktopPanelOpen()) closePhotoSearch();
            else openDesktopInline();
        });
        document.getElementById('mobile-photo-search-btn')?.addEventListener('click', () => hasSearchPhoto() ? closePhotoSearch() : openSearchSheet());
        const input = document.getElementById('card-search');
        const syncCamera = syncSearchControls;
        input?.addEventListener('focus', syncCamera);
        input?.addEventListener('input', () => { syncCamera(); if (input.value.trim()) closeDesktopInline(); });
        input?.addEventListener('blur', () => setTimeout(() => {
            syncCamera();
            const wrapper = document.getElementById('search-wrapper');
            if (!wrapper?.classList.contains('active')) closeDesktopInline();
        }, 100));
        document.addEventListener('pointerdown', event => {
            const wrapper = document.getElementById('search-wrapper');
            if (isDesktopPanelOpen() && wrapper && !wrapper.contains(event.target)
                && !event.target.closest('.photo-ui-manual-name-dropdown')) hidePhotoSearchPreservingState();
        });
        syncCamera();

        // 소개 페이지에서 카메라를 선택한 경우에만 서비스의 사진 선택 화면을 연다.
        if ((root.PageRoutes?.read() ?? root.location?.hash) === '#search?photo=1' && typeof serviceUiReady !== 'undefined') {
            serviceUiReady.then(() => {
                if ((root.PageRoutes?.read() ?? location.hash) !== '#search?photo=1') return;
                history.replaceState(history.state, '', root.PageRoutes?.href('#search') ?? '#search');
                if (document.documentElement.classList.contains('is-mobile-device') || root.matchMedia('(max-width: 600px)').matches) openSearchSheet();
                else openDesktopInline();
            }, () => {});
        }
    }

    root.PhotoCardSearch = { init, createRegistrationSheet, renderRegistrationPreview, requireRegistrationLogin, endRegistrationSession, refreshSearchControls: syncSearchControls, openPicker, openRegistrationSheet, openInlineRegistration, closeInlineRegistration, detectRegionsFromImageData, normalizeRegions, sortRegionsReadingOrder, orderQuad, getDetectorStatus: () => detectorStatus, isDesktopBusy: () => (states.search.phase === 'detecting' || states.search.busy) && states.search.root?.id === 'desktop-photo-search-panel', hasDesktopPhoto: () => hasSearchPhoto() && states.search.root?.id === 'desktop-photo-search-panel', CARD_ART_CROPS, MAX_REGIONS, ANALYSIS_BATCH_SIZE };
    if (typeof module === 'object' && module.exports) module.exports = { detectRegionsFromImageData, normalizeRegions, sortRegionsReadingOrder, orderQuad, iou, CARD_ART_CROPS, MAX_REGIONS, ANALYSIS_BATCH_SIZE };
    else document.addEventListener('DOMContentLoaded', init);
})(typeof window !== 'undefined' ? window : globalThis);
