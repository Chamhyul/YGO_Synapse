// 외부 API/실계정과 관계없는 집계 검사용 합성 값.
const traffic={today:'2026-10-27',yesterday:'2026-10-26',timeZone:'Asia/Seoul',hostname:'ygo-synapse.web.app',queriedAt:'2026-10-27T05:00:00Z',limited:false,
  current:{activeUsers:12,sessions:15,screenPageViews:20},previous:{activeUsers:9,sessions:11,screenPageViews:13},
  daily:Array.from({length:30},(_,i)=>({date:new Date(Date.UTC(2026,8,28+i)).toISOString().slice(0,10),value:i%8}))};
const errors={periodStart:'2026-10-26T05:00:00Z',queriedAt:'2026-10-27T05:00:00Z',partial:false,occurrenceCount:12,groupCount:2,
  topErrors:[{description:'처리 시간 초과',feature:'카드 데이터 처리',count:9,lastSeen:'2026-10-27T04:00:00Z'},{description:'외부 서비스 연결 실패',feature:'외부 연동',count:3,lastSeen:null}]};
module.exports={traffic,errors};
