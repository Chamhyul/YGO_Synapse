"""Secret Manager에서 읽은 DSN을 출력/파일/명령 인자 없이 시험 컨테이너에 전달한다."""
import subprocess,json,sys
from pathlib import Path
kind=sys.argv[1]
if kind not in ['api','crawler']:raise SystemExit('INVALID_TARGET')
name='ygo-synapse-transition-db' if kind=='api' else 'ygo-synapse-transition-crawler-db'
r=subprocess.run(['gcloud','secrets','versions','access','latest','--secret',name,'--project','ygo-synapse'],capture_output=True,text=True)
if r.returncode:raise SystemExit('SECRET_ACCESS_FAILED')
configuration={'DATABASE_URL':r.stdout,'TRANSITION_ENV':'preview','SUPABASE_PROJECT_REF':'xeipznzgzvmybnsxavin'}
code='''let raw='';process.stdin.on('data',c=>raw+=c);process.stdin.on('end',async()=>{const {Pool}=require('pg');const env=JSON.parse(raw),pool=new Pool({connectionString:env.DATABASE_URL,max:1,connectionTimeoutMillis:10000});try{const r=await pool.query('select current_user as role,(select count(*)::int from catalog.cards) as cards');console.log(JSON.stringify(r.rows));}catch(e){console.error('DB_CONNECTION_FAILED:'+e.code+':'+String(e.message).replaceAll(new URL(env.DATABASE_URL).password,'[redacted]').slice(0,160));process.exitCode=1;}finally{await pool.end();}});'''
certificate=Path(__file__).resolve().parent/'api'/'supabase-ca.crt'
c=subprocess.run(['docker','run','--rm','-i','-v',f'{certificate}:/app/api/supabase-ca.crt:ro','-e','NODE_EXTRA_CA_CERTS=/app/api/supabase-ca.crt','--entrypoint','node','ygo-synapse:sql-transition','-e',code],input=json.dumps(configuration),text=True)
raise SystemExit(c.returncode)
