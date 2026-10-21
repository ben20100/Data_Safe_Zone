'use strict';
function summarizeImprovedVulnerable(origins, states) {
  const totals={age55plus:0,disabled:0,welfare:0};
  for(let i=0;i<origins.length;i++){
    if(states[i]!=='improved')continue;
    for(const key of Object.keys(totals)){
      const value=origins[i][key];
      // Missing estimates must not appear as zero beneficiaries.
      if(value==null||!Number.isFinite(value)||value<0)totals[key]=null;
      else if(totals[key]!==null)totals[key]+=value;
    }
  }
  return totals;
}
if(typeof module!=='undefined')module.exports={summarizeImprovedVulnerable};
(()=>{
  if(typeof window==='undefined')return;
  const version='__DASHBOARD_DATA_VERSION__';
  const base=new URL('data/',document.baseURI),cache=new Map();
  let worker=null,sequence=0;const pending=new Map();
  async function read(name){
    if(!cache.has(name))cache.set(name,(async()=>{
      if(typeof DecompressionStream==='undefined')throw new Error('최신 Chrome, Edge 또는 Safari에서 열어주세요.');
      const url=new URL(name+'.json.gz',base);url.searchParams.set('v',version);const response=await fetch(url);
      if(!response.ok)throw new Error('정적 분석 자료를 불러오지 못했습니다. 새로고침해 주세요.');
      const bytes=new Uint8Array(await response.arrayBuffer());
      return bytes[0]===31&&bytes[1]===139?new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json():JSON.parse(new TextDecoder().decode(bytes));
    })().catch(error=>{cache.delete(name);throw error;}));
    return cache.get(name);
  }
  async function common(){const c=await read('common');if(!c.index)c.index=new Map(c.origins.map((o,i)=>[o.id,i]));return c;}
  async function candidates(origin,mid){
    const [c,catalog]=await Promise.all([common(),read('candidates')]);const index=c.index.get(origin);if(index==null)throw new Error('존재하지 않는 인구클러스터입니다.');
    const stats=catalog.stats[mid];if(!stats)throw new Error('분석 대상 업종이 아닙니다.');
    return catalog.rows[index].map(row=>{
      const local=stats.market_median[row.market_index];
      return {...row,default_attractiveness:local??stats.median,attractiveness_basis:local==null?'서울 해당 업종 중앙값':'상권 내 해당 업종 중앙값',existing_count:stats.counts[row.market_index]};
    });
  }
  function runWorker(message){
    if(!worker){const url=new URL('simulation-worker.js',document.baseURI);url.searchParams.set('v',version);worker=new Worker(url);worker.onmessage=e=>{const task=pending.get(e.data.id);if(!task)return;pending.delete(e.data.id);e.data.error?task.reject(new Error(e.data.error)):task.resolve(e.data.result);};worker.onerror=()=>{for(const p of pending.values())p.reject(new Error('브라우저 계산을 실행하지 못했습니다.'));pending.clear();worker.terminate();worker=null;};}
    return new Promise((resolve,reject)=>{const id=++sequence;pending.set(id,{resolve,reject});worker.postMessage({...message,id,base:base.href,version});});
  }
  async function simulate(body){
    const [c,category,available]=await Promise.all([common(),read('category-'+body.mid),candidates(body.origin,body.mid)]);
    const candidate=available.find(row=>row.market_id===body.market&&row.shop_id===body.shop);if(!candidate)throw new Error('도달 가능한 상권의 입점 기준점을 선택하세요.');
    const result=await runWorker({mid:body.mid,ref:candidate.ref,count:body.count,attractiveness:body.attractiveness});
    const i=c.index.get(body.origin),before=result.before[i],after=result.after[i];
    return {...result,improved_vulnerable_population:summarizeImprovedVulnerable(c.origins,result.states),origin:body.origin,mid:body.mid,market_id:body.market,count:body.count,candidate,
      attractiveness:body.attractiveness,before,after,delta:after-before,percent_change:before===0?null:(after-before)/before*100,
      before_percentile:category.response.records[i].percentile,fixed_threshold:category.response.threshold,review:result.review[i],
      records:category.response.records.map((r,j)=>({id:r.id,lon:r.lon,lat:r.lat,before:result.before[j],after:result.after[j],delta:result.deltas[j],state:result.states[j]}))};
  }
  window.DashboardStaticClient={async request(path,body){
    const [route,query]=path.split('?'),p=new URLSearchParams(query),mid=p.get('mid')||'22';
    if(route==='meta')return (await common()).meta;
    if(route==='geography')return read('geography');
    if(route==='category')return mid==='all'?read('all-'+(p.get('aggregate')||'percentile')):(await read('category-'+mid)).response;
    if(route==='candidates')return candidates(p.get('origin'),mid);
    if(route==='detail'){
      const c=await common(),i=c.index.get(p.get('origin'));if(i==null)throw new Error('존재하지 않는 인구클러스터입니다.');
      if(mid==='all')return {...c.origins[i],metrics:[],review:(await read('all-percentile')).records[i].review,reasons:['전체 업종 종합지수는 업종별 접근성의 분포를 합쳐 비교한 값입니다.','아래 업종별 백분위에서 특히 낮은 업종을 선택해 공급·거리·경쟁 수요를 확인하세요.']};
      return {...c.origins[i],...(await read('category-'+mid)).details[i]};
    }
    if(route==='simulate')return simulate(body);
    throw new Error('지원하지 않는 분석 요청입니다.');
  }};
})();
