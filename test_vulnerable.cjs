const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const zlib=require('node:zlib');
const vm=require('node:vm');
const {summarizeImprovedVulnerable}=require('./pages-client.js');
const {evaluateScenario}=require('./simulation-worker.js');
const origins=[{age55plus:20.5,disabled:3,welfare:6},{age55plus:90,disabled:10,welfare:30},{age55plus:4.5,disabled:2,welfare:1}];
assert.deepEqual(summarizeImprovedVulnerable(origins,['improved','declined','improved']),{age55plus:25,disabled:5,welfare:7});
assert.deepEqual(summarizeImprovedVulnerable(origins,['unchanged','declined','unchanged']),{age55plus:0,disabled:0,welfare:0});
assert.equal(summarizeImprovedVulnerable([{age55plus:1,disabled:null,welfare:2}],['improved']).disabled,null);
const read=name=>JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname,'docs/data',name+'.json.gz'))));
const common=read('common'),refs=read('reference-od');
for(const scenario of JSON.parse(fs.readFileSync(path.join(__dirname,'cache/pages-reference.json'),'utf8'))){
  const result=evaluateScenario(read('model-'+scenario.mid),refs[scenario.ref],scenario.count,scenario.attractiveness);
  const totals=summarizeImprovedVulnerable(common.origins,result.states);
  for(const key of ['age55plus','disabled','welfare']){
    const expected=common.origins.filter((_,i)=>scenario.after[i]-result.before[i]>1e-8*Math.abs(result.before[i])).reduce((sum,o)=>sum+o[key],0);
    assert.ok(Math.abs(totals[key]-expected)<1e-6,`${scenario.mid}/${scenario.count}: ${key}`);
    if(scenario.count===0)assert.equal(totals[key],0);
  }
}
assert.equal(fs.readFileSync(path.join(__dirname,'dist/app.js'),'utf8'),fs.readFileSync(path.join(__dirname,'docs/app.js'),'utf8'));
const panel={innerHTML:''},button={};
const context=vm.createContext({Intl,document:{querySelector:s=>s==='#right-content'?panel:button}});
vm.runInContext(fs.readFileSync(path.join(__dirname,'dist/app.js'),'utf8').replace(/boot\(\);\s*$/,''),context);
vm.runInContext(`state.page='simulation';state.meta={run_id:'test',industries:[]};state.selected='test';state.data={records:[{id:'test',gu:'서울',dong:'테스트'}]};
state.result={mid:'22',count:1,before:1,after:2,delta:1,percent_change:100,market_id:'test',improved_clusters:1,improved_population:100,declined_clusters:0,declined_population:0,recovered_population:0,new_store_demands:[1],audit:{},improved_vulnerable_population:{age55plus:25,disabled:5,welfare:7}};
renderSimResult();`,context);
assert.ok(panel.innerHTML.includes('접근성이 개선된 취약계층'));
for(const count of [25,5,7])assert.ok(panel.innerHTML.includes(`약 ${count}명`));
assert.ok(panel.innerHTML.includes('집단 간 중복'));
vm.runInContext('state.result.improved_vulnerable_population.disabled=null;renderSimResult();',context);
assert.ok(panel.innerHTML.includes('자료 없음'));
console.log('Verified vulnerable population totals for mixed, unchanged, missing-data and actual scenarios.');
