"""공개 수록 정보와 검증된 배포 묶음으로 5005 전용 검수 자료를 만든다."""
import argparse
import hashlib
import json
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import urlopen

root = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser()
parser.add_argument('release', type=Path)
parser.add_argument('--cached', action='store_true')
parser.add_argument('--pending', type=Path, help='검수할 신규 OF 판본의 CID:locale:CIID → HD Arts ID 또는 null')
args = parser.parse_args()
release = args.release
pending = json.loads(args.pending.read_text()) if args.pending else {}
if not isinstance(pending, dict) or any(
        not re.fullmatch(r'[0-9]+:[a-z]{2}:[0-9]+', key) or
        (value is not None and not re.fullmatch(r'[0-9]+', str(value))) for key, value in pending.items()):
    raise ValueError('신규 OF 검수 목록 형식 오류')
hd = root / 'previews/artwork-storage/data/full'
output = root / 'previews/admin-overframes'
output.mkdir(exist_ok=True)
(root / 'previews/admin-overframe-state').mkdir(exist_ok=True)
index = json.loads((release / 'manifest.json').read_text())['index']
blobs = {line.split('/')[-1].split('.')[0]: line.split()[2]
         for line in (hd / 'hd-tree.txt').read_text().splitlines() if 'arts/' in line}
revision = '6ed4c70733b98fc117dcad4a098b4c0f8f8a0a07'


def download(url):
    for attempt in range(3):
        try:
            with urlopen(url, timeout=25) as response:
                return response.read()
        except OSError:
            if attempt == 2:
                raise


def original(image_id):
    if not re.fullmatch(r'[0-9]+', image_id):
        raise ValueError(image_id)
    blob = blobs[image_id]
    target = output / (blob + '.jpg')
    for file in (target, hd / f'hd-files/{image_id[-2:]}/{image_id}.jpg', hd / f'hd-archive/{image_id}.jpg'):
        if file.is_file():
            data = file.read_bytes()
            break
    else:
        result = subprocess.run(['git', '--no-lazy-fetch', '--git-dir=' + str(hd / 'hd.git'), 'cat-file', 'blob', blob],
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        data = result.stdout if not result.returncode else download(
            f'https://code.moenext.com/api/v4/projects/362/repository/files/arts%2F{image_id}.jpg/raw?ref={revision}')
    if hashlib.sha1(f'blob {len(data)}\0'.encode() + data).hexdigest() != blob:
        raise ValueError('원본 불일치 ' + image_id)
    if not target.exists():
        target.write_bytes(data)
    return target.name


def card_data(cid):
    card = json.loads(download(f'https://ygo-synapse.web.app/api/v2/cards/{cid}?locale=ko'))['card']
    if card['cid'] != cid:
        raise ValueError(cid)
    return card


def build(cards):
    rows, current, assets = [], {}, set()
    found = set()
    for card in cards:
        cid = card['cid']
        sources = {s['id']: s for art in card['artworks'] for s in art['sources']}
        packs = {p['id']: p for p in card['printings']}
        for variant in card['variants']:
            source = sources.get(variant['artworkSourceId'])
            pack = packs[variant['printingId']]
            locale, ciid = pack['locale'], variant['sourceCiid']
            key = f'{cid}:{locale}:{ciid}'
            entry = index.get(key)
            if not source or not source.get('imageAssetHash'):
                if key not in pending and not (source and source.get('overframe')):
                    continue
                if (not source or (entry and entry.get('sha256')) or
                        (cid, locale, ciid) != (source['cid'], source['locale'], source['ciid'])):
                    raise ValueError('미연결 OF 판본 불일치 ' + key)
                reference = pending.get(key) or (entry or {}).get('overframeReferenceId')
                filename = original(str(reference)) if reference else None
                if filename:
                    assets.add(filename)
                rows.append(dict(cid=cid, name=card['name'], locale=locale, ciid=ciid, pid=pack['pid'],
                                 pack=pack['packName'], number=pack['number'], rarity=variant['rarity'],
                                 verifiedOverframe=True, image='/admin/overframe-media/' + filename if filename else None))
                found.add(key)
                continue
            if (not entry or entry['sourceId'] not in (None, source['id']) or entry['sha256'] != source['imageAssetHash']
                    or (cid, locale, ciid) != (source['cid'], source['locale'], source['ciid'])):
                raise ValueError('배포 판본 불일치 ' + key)
            if bool(entry.get('overframe')) != bool(source.get('overframe')):
                raise ValueError('OF 불일치 ' + key)
            digest = entry['sha256']
            filename = digest + '.webp'
            if filename not in assets:
                data = (release / 'private/illustrations/v2' / cid / filename).read_bytes()
                if hashlib.sha256(data).hexdigest() != digest:
                    raise ValueError('WebP 불일치 ' + key)
                (output / filename).write_bytes(data)
                assets.add(filename)
            if entry.get('overframe'):
                current[key] = filename
                filename = original(entry['overframeReferenceId'])
                assets.add(filename)
            rows.append(dict(cid=cid, name=card['name'], locale=locale, ciid=ciid, pid=pack['pid'],
                             pack=pack['packName'], number=pack['number'], rarity=variant['rarity'],
                             verifiedOverframe=bool(entry.get('overframe')), image='/admin/overframe-media/' + filename))
    if pending.keys() - found:
        raise ValueError('신규 미연결 판본이 아닌 항목 ' + ', '.join(sorted(pending.keys() - found)))
    if not current and not found:
        raise ValueError('검수 가능한 판본 없음')
    temporary = output / 'catalog.pending'
    temporary.write_text(json.dumps(dict(rows=rows, current=current), ensure_ascii=False))
    temporary.replace(output / 'catalog.json')
    print(len(cards), '종', len(current), '기존 OF 판본', len(found), '미연결 OF 판본', len(rows), '수록행', len(assets), '이미지')


cids = sorted({key.split(':')[0] for key, item in index.items() if item.get('overframe')} |
              {key.split(':')[0] for key in pending})
cache = root / 'previews/admin-overframe-cards.json'
if not args.cached:
    with ThreadPoolExecutor(max_workers=3) as pool:
        cache.write_text(json.dumps(list(pool.map(card_data, cids))))
build(json.loads(cache.read_text()))
