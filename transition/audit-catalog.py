"""기존 GCP 자격증명으로 체크포인트/시험 DB만 조회. 비밀값은 stdin으로 전달."""
import argparse
import json
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument('--run-id', default='full-20261030')
parser.add_argument('--pack-limit', type=int, default=20, help='언어별 원문 대조 팩 수. 0은 전체')
parser.add_argument('--sql', action='store_true', help='DB 조회 없이 SQL과 대조 범위만 출력')
args = parser.parse_args()

def capture(command):
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode:
        raise SystemExit('AUDIT_CREDENTIAL_ACCESS_FAILED')
    return result.stdout.strip()

config = {'accessToken': capture(['gcloud', 'auth', 'print-access-token']),
          'runId': args.run_id, 'packLimit': args.pack_limit}
if not args.sql:
    config['databaseUrl'] = capture(['gcloud', 'secrets', 'versions', 'access', 'latest',
        '--secret', 'ygo-synapse-transition-db', '--project', 'ygo-synapse'])
root = Path(__file__).resolve().parent
command = ['docker', 'run', '--rm', '-i', '--read-only', '--cap-drop=ALL',
    '-v', str(root / 'api/audit') + ':/app/api/audit:ro',
    '-v', str(root / 'api/supabase-ca.crt') + ':/app/api/supabase-ca.crt:ro',
    '-e', 'NODE_EXTRA_CA_CERTS=/app/api/supabase-ca.crt',
    '--entrypoint', 'node', 'ygo-synapse:sql-transition', 'audit/run.cjs']
if args.sql:
    command.append('--sql')
raise SystemExit(subprocess.run(command, input=json.dumps(config), text=True).returncode)
