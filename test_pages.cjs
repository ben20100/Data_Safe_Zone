const fs=require('node:fs');
const zlib=require('node:zlib');
const path=require('node:path');
const assert=require('node:assert/strict');
const {evaluateScenario}=require('./simulation-worker.js');
const read=name=>JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname,'docs/data',name+'.json.gz'))));
const common=read('common');
const refs=read('reference-od');
const report={baseline:common.meta.run_id,baselines:[],scenarios:[]};
for(const industry of common.meta.industries){
  const mid=industry.shinhan_mid_code;
  const model=read('model-'+mid),result=evaluateScenario(model,null,0,1);
  let maxRelative=0;
  for(let i=0;i<model.baseline.length;i++){
    const difference=Math.abs(result.after[i]-model.baseline[i]);
    assert.ok(difference<=Math.abs(model.baseline[i])*1e-7,`baseline mismatch ${mid} ${i}`);
    if(model.baseline[i])maxRelative=Math.max(maxRelative,difference/Math.abs(model.baseline[i]));
  }
  assert.equal(result.improved_population,0);assert.equal(result.declined_population,0);
  report.baselines.push({mid,maxRelative});
  console.log('baseline',mid,'verified');
}
for(const c of JSON.parse(fs.readFileSync(path.join(__dirname,'cache/pages-reference.json'),'utf8'))){
  const result=evaluateScenario(read('model-'+c.mid),refs[c.ref],c.count,c.attractiveness);
  for(let i=0;i<c.after.length;i++)assert.ok(Math.abs(result.after[i]-c.after[i])<=2e-7*Math.abs(c.after[i]),`scenario mismatch ${c.mid} ${c.count} ${i}`);
  for(let i=0;i<c.demands.length;i++)assert.ok(Math.abs(result.new_store_demands[i]-c.demands[i])<=2e-7*Math.abs(c.demands[i]));
  assert.equal(result.improved_population,c.improved_population);
  report.scenarios.push({mid:c.mid,count:c.count,origin:c.origin_index,verified:true});
}
fs.writeFileSync(path.join(__dirname,'cache/pages-verification.json'),JSON.stringify(report,null,2));
console.log('Verified',report.baselines.length,'industry baselines and',report.scenarios.length,'actual scenarios.');
