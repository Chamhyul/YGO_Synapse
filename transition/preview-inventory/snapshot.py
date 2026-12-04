"""시험 API의 읽기 전용 연결로 공개 카탈로그만 복사한다."""

import argparse
from pathlib import Path
import subprocess
from urllib.parse import parse_qs, unquote, urlsplit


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


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    output = parser.parse_args().output.resolve(strict=True)
    if not output.is_dir() or any(output.iterdir()):
        parser.error("비어 있는 출력 디렉터리가 필요합니다.")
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
                  unquote(target.path.removeprefix("/")), tls]
    if any("\n" in value or "\r" in value for value in connection):
        raise SystemExit("시험 API DB 주소 형식을 확인해 주세요.")
    variables = ["PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE", "PGSSLMODE"]
    read_connection = "; ".join(f"IFS= read -r {name}" for name in variables)
    shell = f"set -e; {read_connection}; export {' '.join(variables)}; exec psql -X -w -v ON_ERROR_STOP=1"

    sql = ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;",
           "SET LOCAL statement_timeout = '45s';",
           "SELECT 1 / (current_user = 'synapse_transition_api')::int AS trial_role;"]
    imports = []
    for table, columns in TABLES.items():
        sql.append(f"\\copy (SELECT {columns} FROM catalog.{table}) TO '/snapshot/{table}.csv' WITH (FORMAT csv)")
        imports.append(f"\\copy catalog.{table} ({columns}) FROM '/input/catalog/{table}.csv' WITH (FORMAT csv)")
    sql.append("COMMIT;")
    subprocess.run(
        ["docker", "run", "--rm", "-i", "--pull=never", "--read-only", "--cap-drop=ALL",
         "--mount", f"type=bind,src={output},dst=/snapshot",
         "--mount", f"type=bind,src={ca},dst=/supabase-ca.crt,readonly",
         "--env", "PGSSLROOTCERT=/supabase-ca.crt", "--env", "PGCONNECT_TIMEOUT=10",
         "--entrypoint", "sh", "postgres:17-alpine", "-c", shell],
        input="\n".join([*connection, *sql, ""]), text=True, check=True,
    )
    (output / "load.sql").write_text("\n".join(imports) + "\n")


if __name__ == "__main__":
    main()
