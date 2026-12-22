import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Vault} from '../src/vault.mjs'

// Each row defines one authorized synthetic scene with one correct citation per query.
// Captions and transcripts are supplied labels. This evaluation does not perform OCR or ASR.
const scenes=[
 ['automobile road driving','car journey','car','सड़क'],
 ['coffee morning cafe','espresso drinks','coffee','कॉफी'],
 ['ocean waves coast','sea beach','ocean','समुद्र'],
 ['athlete sprint race','fast running','race','दौड़'],
 ['forest leaves trees','green woods','forest','जंगल'],
 ['mobile phone message','cellular call','phone','फ़ोन'],
 ['camera lens photograph','picture photography','camera','कैमरा'],
 ['singer music concert','song performance','music','संगीत'],
 ['summer vacation hotel','tourist holiday','hotel','छुट्टी'],
 ['painting artist canvas','art gallery','artist','चित्र'],
 ['bread kitchen oven','baking food','oven','रसोई'],
 ['soccer stadium player','football team','soccer','फुटबॉल'],
 ['garden flower rose','plant bloom','rose','फूल'],
 ['student school classroom','teacher education','student','विद्यालय'],
 ['aircraft airport pilot','plane flight','pilot','विमान'],
 ['doctor hospital nurse','medical care','hospital','अस्पताल'],
 ['mountain snow winter','ice skiing','winter','बर्फ'],
 ['engineer building bridge','construction design','bridge','पुल'],
 ['book library reading','novel writer','book','पुस्तक'],
 ['fashion clothing dress','designer clothes','dress','कपड़े']
]
const dir=mkdtempSync(join(tmpdir(),'bv-queries-')),ctx={workspace:'coral',principal:'qa'}
const v=new Vault(dir)
try {
  v.grant(ctx)
  const cases=[]
  for(const [i,[body,paraphrase,english,hindi]] of scenes.entries()) {
    const id='BV'+(4700+i),when='00:'+String(10+i).padStart(2,'0')+':07'
    const a=await v.put(ctx,[Buffer.from([body,hindi,'OCR',id,when].join(' '))],
      {name:id,policy:{database:'fulltext',ai_search:'hybrid'}})
    for(const [type,q] of Object.entries({english,paraphrase,hindi,ocrIdentifier:id,timestamp:when}))
      cases.push({type,q,target:a.id})
  }
  await v.drain()
  const metrics={}
  for(const kind of ['lexical','semantic','hybrid']) {
    const results=cases.map(({type,q,target})=>{
      const {items}=v.search(ctx,q,kind)
      const rank=items.findIndex(x=>x.id===target)+1
      const citation=items[0]?.citation===target+':1:1:0'
      return {type,recall5:Number(rank>0&&rank<=5),mrr10:rank?1/rank:0,ndcg10:rank?1/Math.log2(rank+1):0,citationAt1:Number(citation)}
    })
    const summarize=rows=>Object.fromEntries(['recall5','mrr10','ndcg10','citationAt1'].map(k=>[k,
      Number((rows.reduce((s,x)=>s+x[k],0)/rows.length).toFixed(4))]))
    metrics[kind]={overall:summarize(results)}
    for(const type of new Set(cases.map(x=>x.type))) metrics[kind][type]=summarize(results.filter(x=>x.type===type))
  }
  console.log(JSON.stringify({corpus:'20 synthetic scenes, supplied captions and OCR labels',queries:cases.length,
    model:v.model.revision,metrics},null,2))
} finally {v.close();rmSync(dir,{recursive:true,force:true})}
