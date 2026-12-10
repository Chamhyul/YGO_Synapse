"""같은 Pretendard 원본에서 초기 UI용 WOFF2와 전체 글꼴 대체 CSS를 생성한다.

FontTools 4.69.1과 Brotli 1.2.1에서 검증했다.
  python -m pip install fonttools==4.69.1 brotli==1.2.1
  python build-initial-fonts.py public /tmp/initial-fonts > /tmp/initial-fonts.json

출력 JSON의 stylesheet로 replace의 CSS 주소를 교체한다.
font 파일과 CSS 파일은 output 아래에 생성된다.
"""

import argparse
from collections import Counter
import gzip
import hashlib
from html.parser import HTMLParser
from io import BytesIO
import json
from pathlib import Path
import re
import unicodedata

from fontTools import subset
from fontTools.ttLib import TTFont


PRETENDARD_CSS = Path(
    "vendor/ui/aba72a1d60bf725f6cabcd9bc940ea546707378936e5f1a3b4b1f7d4885d1854.css"
)
STYLE_NAMES = {
    100: "Thin",
    200: "ExtraLight",
    300: "Light",
    400: "Regular",
    500: "Medium",
    600: "SemiBold",
    700: "Bold",
    800: "ExtraBold",
    900: "Black",
}
CLIENT_SCRIPTS = ("script.js", "card-suggestion-index.js", "card-suggestion-usage.js")
# 초기 추천과 한글 조합 중에 쓰이는 기존 범위의 추가 완성형을 보존한다.
ADDITIONAL_CODEPOINTS = (0xB208, 0xB799, 0xB9FA, 0xC9D3)
NOTICE = (
    "\n/* YGO UI Text is an OFL-licensed subset of Pretendard 1.3.9. "
    "The original full faces cover all other code points. "
    "License: /legal/Pretendard-LICENSE.txt. */\n"
)


class TextCorpus(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.ignored_tag = None
        self.fragments = []

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.ignored_tag = tag
            return
        self.fragments.extend(
            value for key, value in attrs if value and key in {"placeholder", "aria-label", "alt", "title"}
        )

    def handle_endtag(self, tag):
        if tag == self.ignored_tag:
            self.ignored_tag = None

    def handle_data(self, value):
        if not self.ignored_tag:
            self.fragments.append(value)


def initial_characters(public, snapshot):
    parser = TextCorpus()
    parser.feed((public / "index.html").read_text(encoding="utf-8"))
    text = unicodedata.normalize("NFC", "".join(parser.fragments))
    points = set(map(ord, text))
    points.update(range(32, 127))
    points.update(range(0x3130, 0x3190))
    points.update(ADDITIONAL_CODEPOINTS)

    for name in CLIENT_SCRIPTS:
        contents = (public / name).read_text(encoding="utf-8")
        points.update(map(ord, re.findall(r"[가-힣]", contents)))

    # 여러 검색어가 공유하는 후보 묶음은 검색어 수만 센다.
    catalog = json.loads(gzip.decompress(snapshot.read_bytes()))
    groups = Counter(
        group for query, group in catalog["queries"].items() if re.fullmatch(r"[0-9a-z가-힣ㄱ-ㅣ]+", query)
    )
    priority_chars = Counter()
    for group, uses in groups.items():
        rows = catalog["lists"][catalog["groups"][group][0]]
        for row in rows:
            new_points = set(map(ord, catalog["rows"][row][1])) - points
            for codepoint in new_points:
                priority_chars[codepoint] += uses
    most_used = sorted(priority_chars, key=lambda cp: (-priority_chars[cp], cp))
    points.update(most_used[:160])
    return points


def rename_family(font, weight):
    style = STYLE_NAMES[weight]
    family = "YGO UI Text"
    full = f"{family} {style}"
    postscript = f"YGOUIText-{style}"
    names = {
        1: family, 2: style, 3: full, 4: full, 6: postscript,
        16: family, 17: style, 18: full, 20: postscript,
        21: family, 22: style, 25: postscript,
    }
    table = font["name"]
    for record in list(table.names):
        if record.nameID in names:
            table.setName(names[record.nameID], record.nameID, record.platformID, record.platEncID, record.langID)


def subset_face(source, points, weight):
    with TTFont(source, recalcTimestamp=False) as font:
        options = subset.Options()
        options.name_IDs = ["*"]
        options.name_legacy = True
        options.name_languages = ["*"]
        options.layout_features = ["*"]
        cutter = subset.Subsetter(options)
        cutter.populate(unicodes=points)
        cutter.subset(font)
        rename_family(font, weight)
        output = BytesIO()
        font.save(output)
        return output.getvalue(), set(font.getBestCmap())


def unicode_ranges(points):
    first = last = None
    for codepoint in sorted(points):
        if first is None or codepoint == last + 1:
            if first is None:
                first = codepoint
            last = codepoint
            continue
        yield f"U+{first:X}" if first == last else f"U+{first:X}-{last:X}"
        first = last = codepoint
    if first is not None:
        yield f"U+{first:X}" if first == last else f"U+{first:X}-{last:X}"


def write_asset(output, suffix, contents):
    relative = Path("vendor/ui") / (hashlib.sha256(contents).hexdigest() + suffix)
    target = output / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(contents)
    return "/" + relative.as_posix()


def build(public, output, snapshot):
    source_css = (public / PRETENDARD_CSS).read_text(encoding="utf-8")
    points = initial_characters(public, snapshot)
    files = []
    faces = []
    for base in re.findall(r"@font-face\s*\{([^}]+)\}", source_css):
        weight = int(re.search(r"font-weight: (\d+);", base).group(1))
        original_url = re.search(r"url\('(/vendor/ui/[^']+\.woff2)'\)", base).group(1)
        local_src = re.search(r"local\('[^']+'\)", base).group()
        font, covered = subset_face(public / original_url.lstrip("/"), points, weight)
        font_url = write_asset(output, ".woff2", font)
        ranges = ",".join(unicode_ranges(covered))
        faces.append(
            f"@font-face {{font-family:'Pretendard';font-weight:{weight};font-display:swap;"
            f"src:{local_src}, url('{font_url}') format('woff2');unicode-range:{ranges};}}"
        )
        files.append({
            "path": font_url,
            "size": len(font),
            "chars": len(covered),
            "unused_from_corpus": len(points - covered),
        })

    if len(faces) != len(STYLE_NAMES):
        raise ValueError("Pretendard 원본에서 아홉 굵기를 확인할 수 없습니다.")
    css = source_css + NOTICE + "\n".join(faces) + "\n"
    return {
        "stylesheet": write_asset(output, ".css", css.encode("utf-8")),
        "replace": "/" + PRETENDARD_CSS.as_posix(),
        "fonts": files,
        "corpus": len(points),
        "total": sum(asset["size"] for asset in files),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("public", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--snapshot", type=Path, help="추천 후보 gzip 경로가 기본 파일과 다를 때 지정")
    args = parser.parse_args()
    snapshot = args.snapshot or args.public / "_local-card-suggestions/priority-gzip.txt"
    print(json.dumps(build(args.public, args.output, snapshot), ensure_ascii=False))


if __name__ == "__main__":
    main()
