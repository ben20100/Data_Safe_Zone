'use strict';
function computeAccessibility(model, reference, count, attractiveness) {
  const size=model.population.length, shops=model.attractiveness.length, edges=model.oi.length;
  const maxima=new Float64Array(size).fill(-Infinity), den=new Float64Array(size);
  const logWeight=new Float64Array(edges), utility=new Float64Array(edges), q=new Float64Array(shops);
  const refOi=reference?.oi||[], refD=reference?.distance||[];
  const newLogWeight=new Float64Array(refOi.length), newUtility=new Float64Array(refOi.length);
  for(let k=0;k<edges;k++){
    const i=model.oi[k],j=model.sj[k],m=model.attractiveness[j];
    logWeight[k]=-model.beta[i]*Math.log(Math.max(model.distance[k],10));
    if(m>0){const u=model.alpha[i]*Math.log(m)+logWeight[k];utility[k]=u;if(u>maxima[i])maxima[i]=u;}
  }
  if(count)for(let k=0;k<refOi.length;k++){
    const i=refOi[k];if(!Number.isFinite(model.alpha[i])||!Number.isFinite(model.beta[i]))throw new Error('입점 OD에 필요한 출발 자치구×업종 계수가 없습니다.');newLogWeight[k]=-model.beta[i]*Math.log(Math.max(refD[k],10));
    const u=model.alpha[i]*Math.log(attractiveness)+newLogWeight[k];newUtility[k]=u;if(u>maxima[i])maxima[i]=u;
  }
  for(let k=0;k<edges;k++){
    const i=model.oi[k],j=model.sj[k];
    utility[k]=model.attractiveness[j]>0?Math.exp(utility[k]-maxima[i]):0;
    den[i]+=utility[k];
  }
  if(count)for(let k=0;k<refOi.length;k++){
    const i=refOi[k];newUtility[k]=Math.exp(newUtility[k]-maxima[i]);den[i]+=count*newUtility[k];
  }
  const probabilitySums=new Float64Array(size);
  for(let k=0;k<edges;k++){
    const i=model.oi[k],j=model.sj[k],p=den[i]>0?utility[k]/den[i]:0;
    q[j]+=model.population[i]*p;probabilitySums[i]+=p;
  }
  let newDemand=0;
  if(count)for(let k=0;k<refOi.length;k++){
    const i=refOi[k],p=den[i]>0?newUtility[k]/den[i]:0;
    newDemand+=model.population[i]*p;probabilitySums[i]+=count*p;
  }
  const access=new Float64Array(size), low=new Float64Array(size);
  for(let k=0;k<edges;k++){
    const i=model.oi[k],j=model.sj[k];
    if(model.attractiveness[j]>0&&q[j]>0){const v=(utility[k]/den[i])*model.supply[j]/q[j];access[i]+=v;if(q[j]<1)low[i]+=v;}
  }
  if(count&&newDemand>0)for(let k=0;k<refOi.length;k++){
    const i=refOi[k],v=count*(newUtility[k]/den[i])/newDemand;access[i]+=v;if(newDemand<1)low[i]+=v;
  }
  let maxError=0,allocated=count*newDemand,covered=0;
  for(const demand of q)allocated+=demand;
  for(let i=0;i<size;i++){
    if(!Number.isFinite(access[i]))throw new Error('접근성 계산이 수치 범위를 초과했습니다.');
    if(den[i]>0){covered+=model.population[i];maxError=Math.max(maxError,Math.abs(probabilitySums[i]-1));}
  }
  let weightedAccess=0,activeSupply=newDemand>0?count:0;
  for(let i=0;i<size;i++)weightedAccess+=access[i]*model.population[i];
  for(let j=0;j<shops;j++)if(q[j]>0)activeSupply+=model.supply[j];
  return {access,q,newDemand,review:Array.from(access,(a,i)=>a>0&&low[i]/a>.5),audit:{probability_max_error:maxError,demand_conservation_error:allocated-covered,supply_conservation_error:weightedAccess-activeSupply}};
}
function evaluateScenario(model, reference, count, attractiveness) {
  if(model.method!=='huff_supply_allocation_v3')throw new Error('분석 버전이 일치하지 않습니다. 최신 v3 자료로 새로고침하세요.');
  if(!Number.isInteger(count)||count<0||count>20||!Number.isFinite(attractiveness)||attractiveness<=0||attractiveness>1e9)throw new Error('점포 수 또는 매력도 설정이 올바르지 않습니다.');
  const check=computeAccessibility(model,null,0,1);
  for(let i=0;i<check.access.length;i++){
    const stored=model.baseline[i], tolerance=1e-7*Math.abs(stored);
    if(Math.abs(check.access[i]-stored)>tolerance)throw new Error('브라우저 기준 재계산이 저장 결과와 일치하지 않습니다.');
  }
  const result=count?computeAccessibility(model,reference,count,attractiveness):check;
  if(result.audit.probability_max_error>1e-9||Math.abs(result.audit.demand_conservation_error)>1e-4||Math.abs(result.audit.supply_conservation_error)>1e-6)throw new Error('확률·수요·공급 보존 검증을 통과하지 못했습니다.');
  const states=[],deltas=[];let improved=0,declined=0,recovered=0,improvedCount=0,declinedCount=0;
  for(let i=0;i<check.access.length;i++){
    const before=check.access[i],after=result.access[i],delta=after-before;
    const changed=Math.abs(delta)>1e-8*Math.abs(before);
    const status=changed?(delta>0?'improved':'declined'):'unchanged';states.push(status);deltas.push(delta);
    if(status==='improved'){improved+=model.population[i];improvedCount++;}
    if(status==='declined'){declined+=model.population[i];declinedCount++;}
    if(before===0&&after>0)recovered+=model.population[i];
  }
  return {before:Array.from(check.access),after:Array.from(result.access),deltas,states,review:result.review,
    new_store_demands:Array(count).fill(result.newDemand),improved_population:improved,declined_population:declined,
    recovered_population:recovered,improved_clusters:improvedCount,declined_clusters:declinedCount,audit:result.audit,baseline_audit:check.audit};
}
if(typeof module!=='undefined')module.exports={computeAccessibility,evaluateScenario};
if(typeof self!=='undefined'&&typeof self.postMessage==='function'){
  let cachedMid=null,cachedModel=null,references=null;
  async function read(url){const response=await fetch(url);if(!response.ok)throw new Error('시뮬레이션 자료를 불러오지 못했습니다.');const bytes=new Uint8Array(await response.arrayBuffer());return bytes[0]===31&&bytes[1]===139?new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json():JSON.parse(new TextDecoder().decode(bytes));}
  self.onmessage=async event=>{
    const {id,base,mid,ref,count,attractiveness,version}=event.data;
    try{
      if(cachedMid!==mid){cachedModel=await read(new URL(`model-${mid}.json.gz?v=${encodeURIComponent(version)}`,base));cachedMid=mid;}
      if(!references)references=await read(new URL(`reference-od.json.gz?v=${encodeURIComponent(version)}`,base));
      self.postMessage({id,result:evaluateScenario(cachedModel,references[ref],count,attractiveness)});
    }catch(error){self.postMessage({id,error:error.message});}
  };
}
