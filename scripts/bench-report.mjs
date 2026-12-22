// Derive the chart directly from the real SDK run, including overload.
import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const report=JSON.parse(readFileSync('research/bench-sdk-load.json'))
const rows=report.phases
assert.equal(rows.length,5)
const max=Math.ceil(Math.max(...rows.map(r=>r.latencyMs.p99))/200)*200
const x=v=>185+685*v/max
const text=(a,b,value,size,fill,weight=450,anchor='start')=>
  '<text x="'+a+'" y="'+b+'" text-anchor="'+anchor+'" font-size="'+size+'" font-weight="'+weight+'" fill="'+fill+'">'+value+'</text>'
const box=(a,b,w,h,fill,r=0)=>'<rect x="'+a+'" y="'+b+'" width="'+w+'" height="'+h+'" rx="'+r+'" fill="'+fill+'"/>'
const navy='#10243A',mint='#36D6AE',dim='#ADBFCE',white='#F7F9F6',amber='#FFCA7A'
const svg=['<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="592" viewBox="0 0 1200 592" role="img" aria-labelledby="t d">',
  '<title id="t">BrineVault SDK latency under concurrent load</title>',
  '<desc id="d">Each line shows the median through the 99th percentile. The circle shows p95. Detailed values are in the adjacent table.</desc>',
  box(0,0,1200,592,navy,24),'<g font-family="Inter,system-ui,sans-serif">',
  text(54,56,'BRINEVAULT    /    PERFORMANCE LAB',15,mint,650),
  text(54,106,'How concurrency changes latency',36,white,680),
  text(54,143,'Mixed SDK operations   ·   2 CPU cores   ·   512 MiB limit   ·   2 request workers',18,dim),
  text(54,205,'CLIENTS',14,dim,650),text(1008,205,'P95',14,dim,650,'end'),text(1140,205,'OPS / S',14,dim,650,'end')]
for(let i=0;i<=5;i++){
  const val=i*max/5
  svg.push(box(x(val),220,1,274,'#31465C'),text(x(val),205,val+' ms',14,dim,500,'middle'))
}
for(const [j,p] of rows.entries()) {
  const y=248+j*54,{p50,p95,p99}=p.latencyMs
  const color=p95>=300?amber:mint
  svg.push(text(54,y+6,p.clients,20,white,620),text(93,y+5,p.label,14,dim),
    box(x(p50),y-3,Math.max(1,x(p99)-x(p50)),6,color,3),
    box(x(p50),y-8,2,16,color),box(x(p99),y-8,2,16,color),
    '<circle cx="'+x(p95)+'" cy="'+y+'" r="7" stroke="'+navy+'" stroke-width="2" fill="'+color+'"/>',
    text(1008,y+6,p95.toFixed(1)+' ms',18,color,630,'end'),
    text(1140,y+6,p.opsPerSecond.toFixed(1),18,white,520,'end'))
}
svg.push('<path d="M'+x(300)+' 220V494" stroke="#FFCA7A" stroke-width="1.5" stroke-dasharray="5 5"/>',
  text(54,551,'Line  /  p50 to p99       •       Dot  /  p95       •       Dashed line  /  300 ms normal-load target',17,dim),
  '</g></svg>')
writeFileSync('brand/load.svg',svg.join('\n')+'\n')

// Keep the cost of the first copy visible even when the workload is highly repetitive.
const reuse=JSON.parse(readFileSync('research/bench-reuse.json')).reports
assert.deepEqual(reuse.map(r=>r.count),[1,2,10,20,100])
const light='#F7F9F6', subdued='#4D6372', green='#097965', rust='#9E4926'
const firstX=300, span=590
const savings=[
  '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="550" viewBox="0 0 1200 550" role="img" aria-labelledby="t d">',
  '<title id="t">Net storage saved by reusing one 4 MiB file</title>',
  '<desc id="d">Savings include the whole SQLite catalog. The first copy costs extra. Each additional reference uses the same original. See the table for exact byte counts.</desc>',
  box(0,0,1200,550,light,24),'<g font-family="Inter,system-ui,sans-serif">',
  text(52,53,'BRINEVAULT   /   STORAGE',16,green,700),
  text(52,103,'When does a second copy pay off?',38,navy,680),
  text(52,144,'One 4 MiB file in one workspace. Includes the full catalog. Search is off.',20,subdued),
  text(52,201,'REFERENCES',15,subdued,650),text(1144,201,'NET SAVED',15,subdued,650,'end')
]
for(const pct of [0,25,50,75,100]){
  const xx=firstX+span*pct/100
  savings.push(text(xx,201,pct+'%',16,subdued,550,'middle'),box(xx,218,1.5,242,pct?'#DDE6E3':'#839C99'))
}
for(const [i,r] of reuse.entries()){
  const y=240+i*50
  const net=1-(r.catalog+r.payload)/r.logical
  assert.equal(net,r.netSavings)
  const delta=span*net
  savings.push(text(52,y+7,String(r.count),22,navy,610),
    box(firstX+Math.min(0,delta),y-10,Math.abs(delta),20,net<0?rust:green,4),
    text(1144,y+7,(net*100).toFixed(2)+'%',23,net<0?rust:green,690,'end'))
}
savings.push(text(52,510,'Baseline: one full copy per reference. Replicas, backups and request charges are excluded.',18,subdued),'</g></svg>')
writeFileSync('brand/reuse.svg',savings.join('\n')+'\n')

const http=JSON.parse(readFileSync('research/bench-k6.json'))
const steps=http.results.filter(r=>r.phase!=='warmup')
assert.deepEqual(steps.map(r=>r.phase),['normal','peak','stress','recovery'])
const chart=[
  '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="502" viewBox="0 0 1200 502" role="img" aria-labelledby="t d">',
  '<title id="t">Scheduled HTTP traffic and recovery under load</title>',
  '<desc id="d">Each bar shows the 95th percentile response time for successful authorized requests. The final column includes rate limits across all attempts in each phase.</desc>',
  box(0,0,1200,502,navy,24),'<g font-family="Inter,system-ui,sans-serif">',
  text(52,52,'BRINEVAULT   /   HTTP',16,mint,680),
  text(52,101,'Response time during overload and recovery',36,white,680),
  text(52,141,'Small text requests on a local Docker service with 2 CPUs and a 512 MiB limit',19,dim),
  text(52,202,'PHASE',15,dim,650),text(287,202,'REQ / S',15,dim,650,'end'),
  text(340,202,'P95 FOR SUCCESSFUL REQUESTS',15,dim,650),text(1144,202,'HTTP 429',15,dim,650,'end')
]
const ceiling=Math.ceil(Math.max(...steps.map(r=>r.successfulLatencyMs.p95))/50)*50
for(const [i,r] of steps.entries()){
  const y=242+i*52, p95=r.successfulLatencyMs.p95
  const color=r.busy?amber:mint
  assert.ok(r.completed>0 && r.busy>=0 && r.busy<=r.completed && p95>0)
  chart.push(text(52,y+7,r.phase[0].toUpperCase()+r.phase.slice(1),21,white,600),text(287,y+7,r.rate,21,white,550,'end'),
    box(340,y-8,464,16,'#294359',4),box(340,y-8,464*p95/ceiling,16,color,4),
    text(957,y+7,p95.toFixed(2)+' ms',21,color,640,'end'),
    text(1144,y+7,(100*r.busy/r.completed).toFixed(2)+'%',21,color,640,'end'))
}
chart.push(text(52,465,'Each bar starts at zero. The HTTP 429 rate includes all attempts, including rejected requests.',18,dim),'</g></svg>')
writeFileSync('brand/http.svg',chart.join('\n')+'\n')
