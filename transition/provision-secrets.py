"""시험 서비스의 비밀번호를 메모리에서 만들고 Secret Manager에만 전송한다."""
import os,base64,hashlib,hmac,secrets,json,subprocess,sys
project='ygo-synapse';ref='xeipznzgzvmybnsxavin'
passwords={role:secrets.token_urlsafe(36) for role in ['synapse_transition_api','synapse_transition_crawler']}
session=secrets.token_urlsafe(48)
def verifier(password):
 salt=os.urandom(16);salted=hashlib.pbkdf2_hmac('sha256',password.encode(),salt,4096)
 client=hmac.new(salted,b'Client Key','sha256').digest();stored=hashlib.sha256(client).digest();server=hmac.new(salted,b'Server Key','sha256').digest()
 enc=lambda x:base64.b64encode(x).decode()
 return 'SCRAM-SHA-256$4096:'+enc(salt)+'$'+enc(stored)+':'+enc(server)
sql='\n'.join("ALTER ROLE "+r+" LOGIN PASSWORD '"+verifier(p)+"';" for r,p in passwords.items())
# 평문 비밀번호를 출력하지 않는다. 호출자는 검증자를 DB에 전달하고 출력/파일로 남기지 않는다.
print(json.dumps({'role_sql':sql}),flush=True)
def publish(name,value):
 r=subprocess.run(['gcloud','secrets','versions','add',name,'--project',project,'--data-file=-','--quiet'],input=value,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
 if r.returncode:raise RuntimeError('SECRET_PUBLISH_FAILED:'+name)
def db_publish(host):
 if host not in ['aws-0-ap-northeast-2.pooler.supabase.com','aws-1-ap-northeast-2.pooler.supabase.com']:raise RuntimeError('INVALID_POOLER_HOST')
 for role,name in [('synapse_transition_api','ygo-synapse-transition-db'),('synapse_transition_crawler','ygo-synapse-transition-crawler-db')]:
  publish(name,'postgresql://'+role+'.'+ref+':'+passwords[role]+'@'+host+':5432/postgres?sslmode=verify-full')
for line in sys.stdin:
 command=line.strip()
 if command.startswith('publish '):
  db_publish(command.split()[1]);publish('ygo-synapse-transition-session',session);print('PUBLISHED_TEST_SECRETS',flush=True)
 elif command=='done':break
 else:raise RuntimeError('INVALID_COMMAND')
