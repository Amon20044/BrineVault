// Run only via scripts/stress.mjs. There is no cloud target or remote import.
import http from 'k6/http'
import {Counter,Trend} from 'k6/metrics'

const base=__ENV.BV_BASE
const token=__ENV.BV_TOKEN
if(!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(base)||!token) throw Error('local fixture required')
const phase=__ENV.BV_PHASE
const profiles={smoke:[10,3,2,8],warmup:[25,5,4,12],normal:[80,30,64,96],
  peak:[250,20,24,100],stress:[900,20,80,185],recovery:[80,20,64,96],soak:[80,3600,64,96]}
const [rate,seconds,min,max]=profiles[phase]
const normal=['normal','recovery','soak'].includes(phase)
const paths=['seek','status','search','read','retry','verify','seek','status','search','deny']
const latency=Object.fromEntries([...new Set(paths)].map(p=>[p,new Trend('latency_'+p,true)]))
const wrong=new Counter('wrong_result'),busy=new Counter('busy'),denied=new Counter('unauthorized_success')
const timeouts=new Counter('transport_error'),serverError=new Counter('server_error')
const accepted=new Trend('successful_latency',true)
const auth={Authorization:'Bearer '+token}
const text='BrineVault audio campaign. '.repeat(2048)
const id=__ENV.BV_ID
const url=base+'/v1/assets/'+id
export const options={
  scenarios:{workload:{executor:'constant-arrival-rate',rate,timeUnit:'1s',duration:seconds+'s',
    preAllocatedVUs:min,maxVUs:max,gracefulStop:'12s'}},
  maxRedirects:0,summaryTrendStats:['count','med','p(95)','p(99)','max'],
  thresholds:{wrong_result:['count==0'],unauthorized_success:['count==0'],
    ...(normal?{http_req_duration:['p(95)<300'],http_req_failed:['rate<0.01'],dropped_iterations:['count==0']}:{})}
}
export default function(){
  const action=paths[(__VU*7+__ITER)%paths.length]
  const opts={headers:auth,timeout:'8s',redirects:0,tags:{name:action}}
  let r,expected=200
  switch(action) {
    case 'read':r=http.get(url+'/bytes',opts);break
    case 'seek':expected=206; r=http.get(url+'/bytes',{...opts,headers:{...auth,Range:'bytes=137-4232'}});break
    case 'status':r=http.get(url,opts);break
    case 'verify':r=http.post(url+'/verify',null,opts);break
    case 'search':r=http.get(base+'/v1/search?q=campaign&kind=lexical',opts);break
    case 'deny':expected=401;r=http.get(url+'/bytes',{...opts,headers:{},responseCallback:http.expectedStatuses(401)});break
    case 'retry':r=http.post(base+'/v1/assets',text,{...opts,headers:{...auth,
      'X-BV-Name':'draft.md','Idempotency-Key':'ks-'+(__VU%8),'Content-Type':'application/octet-stream'}});break
  }
  latency[action].add(r.timings.duration)
  if(r.status===expected && action!=='deny') accepted.add(r.timings.duration)
  busy.add(+(r.status===429))
  timeouts.add(+(r.status===0))
  serverError.add(+(r.status>=500))
  denied.add(+(action==='deny'&&r.status>=200&&r.status<300))
  let correct=true
  if(r.status===expected) {
    try {
      if(action==='read') correct=r.body===text
      if(action==='seek') correct=r.body===text.slice(137,4233)&&r.headers['Content-Range']==='bytes 137-4232/'+text.length
      if(action==='search') correct=r.json().items.length===1 && r.json().items[0].id===id
      if(action==='status') correct=r.json().id===id && r.json().sha256===__ENV.BV_HASH
      if(action==='verify') correct=r.json().verified===true && r.json().sha256===__ENV.BV_HASH
      if(action==='retry') correct=r.json().reused===true && r.json().sha256===__ENV.BV_HASH
      if(action==='deny') correct=r.json().error==='unauthorized'
    }catch{correct=false}
  } else if(r.status>0 && r.status<400) correct=false
  wrong.add(+!correct)
}
export function handleSummary(data){
  const value=name=>data.metrics[name]?.values??{}
  const count=name=>value(name).count??0
  const trend=name=>{const v=value(name);return {n:v.count,p50:v.med,p95:v['p(95)'],p99:v['p(99)'],max:v.max}}
  return {stdout:JSON.stringify({phase,rate,seconds,planned:rate*seconds,completed:count('http_reqs'),
    dropped:count('dropped_iterations'),failedRate:value('http_req_failed').rate,
    busy:count('busy'),serverError:count('server_error'),transportError:count('transport_error'),
    unauthorizedSuccess:count('unauthorized_success'),wrong:count('wrong_result'),
    latencyMs:trend('http_req_duration'),successfulLatencyMs:trend('successful_latency'),waitingMs:trend('http_req_waiting'),
    byOperation:Object.fromEntries(Object.keys(latency).map(k=>[k,trend('latency_'+k)])),
    receivedBytes:count('data_received'),sentBytes:count('data_sent')})}
}
