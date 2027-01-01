"""시험 API의 읽기 전용 연결로 공개 카탈로그만 복사한다."""

import argparse
from collections import Counter, defaultdict
import csv
from datetime import date, datetime
from html.parser import HTMLParser
from pathlib import Path
import subprocess
from urllib.parse import parse_qs, unquote, urlsplit
from zoneinfo import ZoneInfo


TABLES = {
    "cards": "cid,card_type,properties,lv,attribute,race,atk,def,pendulum_scale,updated_at,revision",
    "card_localizations": "cid,locale,name,card_text,pendulum_text",
    "packs": "pid,locale,name,reported_card_count,updated_at",
    "pack_cards": "pid,locale,cid,position",
    "card_printings": "id,cid,pid,locale,number,number_status",
    "artworks": "id,cid",
    "artwork_sources": "cid,locale,official_ciid,artwork_id,id,image_ciid,image_variant",
    "rarities": "id,display_code,sort_order",
    "rarity_labels": "rarity_id,locale,label,is_preferred,display_code,official_rid",
    "printing_variants": "id,printing_id,rarity_id,is_active,artwork_source_id",
}

OFFICIAL_LOCALES = ("ko", "ja", "ae", "cn", "en", "de", "fr", "it", "es", "pt")
OFFICIAL_LIST = "https://www.db.yugioh-card.com/yugiohdb/card_list.action"
# 공식 목록에서 2005년 소년점프 특전 등의 발매 미상에 사용하는 표시다.
UNKNOWN_OFFICIAL_DATE = date(1990, 1, 1)
RELEASE_PRINTINGS = ".release-printings.csv"


class OfficialPackDates(HTMLParser):
    """공식 수록 페이지의 발매일순 목록에서 팩 ID와 표시 날짜를 연결한다."""

    def __init__(self):
        super().__init__()
        self.depth = 0
        self.list_depth = None
        self.row_depth = None
        self.time_depth = None
        self.pids = set()
        self.time_parts = []
        self.dates = defaultdict(set)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = attrs.get("class", "").split()
        if tag == "div":
            self.depth += 1
            if attrs.get("id") == "update_list":
                self.list_depth = self.depth
            elif self.list_depth is not None and "t_row" in classes:
                self.row_depth = self.depth
                self.pids.clear()
                self.time_parts.clear()
            elif self.row_depth is not None and "time" in classes:
                self.time_depth = self.depth
        elif self.row_depth is not None and tag == "input" and "link_value" in classes:
            link = urlsplit(attrs.get("value", ""))
            if link.path == "/yugiohdb/card_search.action":
                for pid in parse_qs(link.query).get("pid", []):
                    if pid.isascii() and pid.isdecimal():
                        self.pids.add(pid)

    def handle_data(self, data):
        if self.time_depth is not None:
            self.time_parts.append(data)

    def handle_endtag(self, tag):
        if tag != "div":
            return
        if self.depth == self.time_depth:
            self.time_depth = None
        if self.depth == self.row_depth:
            self.row_depth = None
            value = "".join(self.time_parts).strip().replace("/", "-")
            try:
                release_date = date.fromisoformat(value)
            except ValueError:
                release_date = None
            for pid in self.pids:
                self.dates[pid].add(release_date if len(self.pids) == 1 else None)
        if self.depth == self.list_depth:
            self.list_depth = None
        self.depth -= 1


def official_pack_dates(today):
    dates = {}
    for locale in OFFICIAL_LOCALES:
        html = subprocess.run(
            ["curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
             "--connect-timeout", "8", "--max-time", "20", "--retry", "2",
             f"{OFFICIAL_LIST}?request_locale={locale}"],
            capture_output=True, check=True, encoding="utf-8",
        ).stdout
        parser = OfficialPackDates()
        parser.feed(html)
        parser.close()
        published = future = unknown = 0
        for pid, possible_dates in parser.dates.items():
            if len(possible_dates) != 1 or None in possible_dates:
                unknown += 1
                continue
            release_date = next(iter(possible_dates))
            if release_date == UNKNOWN_OFFICIAL_DATE:
                unknown += 1
                continue
            if release_date > today:
                future += 1
                continue
            dates[pid, locale] = release_date
            published += 1
        if not published:
            raise SystemExit(f"공식 수록 목록에서 발매일을 확인하지 못했습니다 ({locale}).")
        print(f"공식 수록 목록 {locale}: 발매 {published}, 미래 {future}, 미확인 {unknown}", flush=True)
    return dates


def write_suggestion_dates(output, pack_dates):
    dates_by_cid = defaultdict(lambda: date.min)
    dates_by_number = defaultdict(lambda: date.min)
    known_packs = set()
    unknown_packs = set()
    with (output / RELEASE_PRINTINGS).open(encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            pack = row["pid"], row["locale"]
            release_date = pack_dates.get(pack)
            if release_date is None:
                unknown_packs.add(pack)
                continue
            known_packs.add(pack)
            cid = int(row["cid"])
            dates_by_cid[cid] = max(dates_by_cid[cid], release_date)
            if row["number"]:
                key = row["number"], cid
                dates_by_number[key] = max(dates_by_number[key], release_date)

    with (output / "names.csv").open(encoding="utf-8", newline="") as handle:
        name_cids = {int(row["cid"]) for row in csv.DictReader(handle)}
    dated_cids = sorted(name_cids & dates_by_cid.keys())
    with (output / "release_names.csv").open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["cid", "releaseDate"])
        writer.writerows((cid, dates_by_cid[cid].isoformat()) for cid in dated_cids)
    with (output / "release_numbers.csv").open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["value", "cid", "releaseDate"])
        writer.writerows((value, cid, known.isoformat()) for (value, cid), known in sorted(dates_by_number.items()))
    with (output / "numbers.csv").open(encoding="utf-8", newline="") as handle:
        number_pairs = sum(1 for _ in csv.DictReader(handle))
    print(f"카드명 CID 발매일 {len(dated_cids)}/{len(name_cids)}, 번호·CID 발매일 {len(dates_by_number)}/{number_pairs}")
    print(f"DB 수록 팩 발매일 확인 {len(known_packs)}, 미확인 {len(unknown_packs)}")
    if unknown_packs:
        unknown_by_locale = Counter(locale for _, locale in unknown_packs)
        print("DB 수록 팩 미확인 로캘별: " + ", ".join(f"{locale} {count}" for locale, count in sorted(unknown_by_locale.items())))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--suggestions-only", action="store_true", help="공개 카드명·번호·종류와 CID만 내보냅니다.")
    parser.add_argument("--with-release-dates", action="store_true", help="공식 수록 목록의 확인된 발매일도 내보냅니다.")
    args = parser.parse_args()
    if args.with_release_dates and not args.suggestions_only:
        parser.error("--with-release-dates는 --suggestions-only와 함께 사용합니다.")
    output = args.output.resolve(strict=True)
    if not output.is_dir() or any(output.iterdir()):
        parser.error("비어 있는 출력 디렉터리가 필요합니다.")
    pack_dates = official_pack_dates(datetime.now(ZoneInfo("Asia/Seoul")).date()) if args.with_release_dates else None
    ca = Path(__file__).resolve().parents[1] / "api" / "supabase-ca.crt"
    secret = subprocess.run(
        ["gcloud", "secrets", "versions", "access", "latest", "--project=ygo-synapse",
         "--secret=ygo-synapse-transition-db", "--quiet"],
        capture_output=True, text=True, check=True,
    ).stdout.strip()
    target = urlsplit(secret)
    project = "xeipznzgzvmybnsxavin"
    role = "synapse_transition_api"
    tls = parse_qs(target.query).get("sslmode", [""])[0]
    direct = target.hostname == f"db.{project}.supabase.co" and target.username == role
    pooled = (target.hostname or "").endswith(".pooler.supabase.com") and target.username == f"{role}.{project}"
    if target.scheme not in ("postgres", "postgresql") or not (direct or pooled) or tls not in ("require", "verify-full"):
        raise SystemExit("시험 API 전용 DB 주소가 필요합니다.")
    connection = [target.hostname, str(target.port or 5432), target.username, unquote(target.password or ""),
                  unquote(target.path.removeprefix("/")), "verify-full" if args.suggestions_only else tls]
    if any("\n" in value or "\r" in value for value in connection):
        raise SystemExit("시험 API DB 주소 형식을 확인해 주세요.")
    variables = ["PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE", "PGSSLMODE"]
    read_connection = "; ".join(f"IFS= read -r {name}" for name in variables)
    shell = f"set -e; {read_connection}; export {' '.join(variables)}; exec psql -X -w -v ON_ERROR_STOP=1"

    sql = ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;",
           "SET LOCAL statement_timeout = '45s';",
           "SELECT 1 / (current_user = 'synapse_transition_api')::int AS trial_role;"]
    imports = []
    if args.suggestions_only:
        sql += [
            "SELECT 1 / (current_setting('transaction_read_only') = 'on' "
            "AND current_setting('transaction_isolation') = 'repeatable read')::int AS read_scope;",
            "\\copy (SELECT DISTINCT name COLLATE \"C\" AS value, cid FROM catalog.card_localizations "
            "ORDER BY value, cid) TO '/snapshot/names.csv' WITH (FORMAT csv, HEADER true)",
            "\\copy (SELECT cid, card_type AS \"cardType\" FROM catalog.cards ORDER BY cid) "
            "TO '/snapshot/card_types.csv' WITH (FORMAT csv, HEADER true)",
            "\\copy (SELECT DISTINCT number COLLATE \"C\" AS value, cid FROM catalog.card_printings WHERE number IS NOT NULL "
            "ORDER BY value, cid) TO '/snapshot/numbers.csv' WITH (FORMAT csv, HEADER true)",
        ]
    else:
        for table, columns in TABLES.items():
            sql.append(f"\\copy (SELECT {columns} FROM catalog.{table}) TO '/snapshot/{table}.csv' WITH (FORMAT csv)")
            imports.append(f"\\copy catalog.{table} ({columns}) FROM '/input/catalog/{table}.csv' WITH (FORMAT csv)")
    if pack_dates is not None:
        sql.append("\\copy (SELECT DISTINCT pid, locale, cid, number FROM catalog.card_printings) "
                   f"TO '/snapshot/{RELEASE_PRINTINGS}' WITH (FORMAT csv, HEADER true)")
    sql.append("COMMIT;")
    try:
        subprocess.run(
            ["docker", "run", "--rm", "-i", "--pull=never", "--read-only", "--cap-drop=ALL",
             "--mount", f"type=bind,src={output},dst=/snapshot",
             "--mount", f"type=bind,src={ca},dst=/supabase-ca.crt,readonly",
             "--env", "PGSSLROOTCERT=/supabase-ca.crt", "--env", "PGCONNECT_TIMEOUT=10",
             "--entrypoint", "sh", "postgres:17-alpine", "-c", shell],
            input="\n".join([*connection, *sql, ""]), text=True, check=True,
        )
        if pack_dates is not None:
            write_suggestion_dates(output, pack_dates)
    finally:
        if pack_dates is not None:
            (output / RELEASE_PRINTINGS).unlink(missing_ok=True)
    if imports:
        (output / "load.sql").write_text("\n".join(imports) + "\n")


if __name__ == "__main__":
    main()
