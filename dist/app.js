'use strict';
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const state = {page:'map', mid:'22', aggregate:'percentile', district:'all', search:'', weakOnly:true, selected:null, data:null, meta:null, geo:null, candidates:[], candidate:null, result:null, simMid:'22', busy:false};
let map, originLayer, marketLayer, selectedLayer, labelLayer, boundaries, tiles, categoryRequest=0, detailRequest=0, candidatesRequest=0, simulationRequest=0;
const markers = new Map();
const nf = new Intl.NumberFormat('ko-KR');
const n = v => v == null ? '—' : nf.format(Math.round(v));
const dec = (v, digits=1) => v == null ? '—' : new Intl.NumberFormat('ko-KR',{maximumFractionDigits:digits}).format(v);
function val(v) { if(v == null || !Number.isFinite(v)) return '—'; if(v===0) return '0'; return Number(v).toPrecision(4); }
const esc = s => String(s ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const label = id => state.data?.records.find(r=>r.id===id);
const industry = mid => mid==='all'?'전체 업종':state.meta?.industries.find(i=>i.shinhan_mid_code===mid)?.shinhan_mid_name || mid;
const shortId = id => id?.split('_').at(-1) || '';
const options = (items,value) => items.map(([v,t])=>`<option value="${esc(v)}" ${v===value?'selected':''}>${esc(t)}</option>`).join('');
const industryOptions = mid => options(state.meta.industries.map(i=>[i.shinhan_mid_code,i.shinhan_mid_name]),mid);
function toast(message) { const el=$('#toast');el.textContent=message;el.hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.hidden=true,6500); }
async function api(path,body) {
  if(window.DashboardStaticClient)return window.DashboardStaticClient.request(path,body);
  const response = await fetch(`/api/${path}`, body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {});
  const data = await response.json(); if(!response.ok) throw new Error(data.error || '자료를 불러오지 못했습니다.'); return data;
}
function loading(on,text='분석 자료를 불러오는 중') { const el=$('#loading');el.hidden=!on;el.innerHTML=`<span class="spinner"></span>${esc(text)}`; }
function percentileLabel() { return state.mid==='all' ? (state.aggregate==='raw'?'전체 업종 원점수 합':'전체 업종 백분위 합') : `${industry(state.mid)} 접근성`; }
function listRecords() { return (state.data?.records || []).filter(r=>(!state.weakOnly || r.weak) && (state.district==='all'||r.gu===state.district) && (!state.search || `${r.gu} ${r.dong} ${r.id}`.includes(state.search))).sort((a,b)=>(a.value??Infinity)-(b.value??Infinity)||a.id.localeCompare(b.id)); }

function initMap() {
  map = L.map('map',{zoomControl:false,preferCanvas:true,minZoom:10,maxZoom:18}).setView([37.554,126.99],11);
  L.control.zoom({position:'topright'}).addTo(map);
  L.control.scale({position:'bottomleft',imperial:false}).addTo(map);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');
  map.attributionControl.addAttribution('경계: 통계청 SGIS · 분석 기준자료');
  boundaries=L.geoJSON(state.geo.districts,{style:{color:'#a3b1cb',weight:1.1,fillColor:'#fcfcfe',fillOpacity:1},interactive:false}).addTo(map);
  labelLayer=L.layerGroup().addTo(map);
  for(const feature of state.geo.districts.features) L.marker(feature.properties.label,{interactive:false,icon:L.divIcon({className:'district-label',html:esc(feature.properties.name),iconSize:[65,20],iconAnchor:[30,10]})}).addTo(labelLayer);
  marketLayer=L.layerGroup().addTo(map);originLayer=L.layerGroup().addTo(map);selectedLayer=L.layerGroup().addTo(map);
  $('#fit-map').addEventListener('click',()=>map.fitBounds(boundaries.getBounds(),{padding:[20,35]}));
  map.fitBounds(boundaries.getBounds(),{padding:[20,35]});
}

function drawMap() {
  if(!state.data || !map) return;
  originLayer.clearLayers();selectedLayer.clearLayers();marketLayer.clearLayers();markers.clear();
  const rows=state.page==='simulation'?state.data.records:listRecords();
  const results=new Map((state.result?.records||[]).map(r=>[r.id,r]));
  for(const r of rows){
    const result=results.get(r.id);
    const color=state.page==='simulation' && result ? (result.state==='improved'?'#258d7c':result.state==='declined'?'#cc6576':'#b7bfd2') : r.weak?'#5559d6':'#bac3d7';
    const marker=L.circleMarker([r.lat,r.lon],{radius:r.id===state.selected?8:r.weak?4.6:3.2,color:'#ffffff',weight:r.id===state.selected?2:1,fillColor:color,fillOpacity:r.weak||(result&&result.state!=='unchanged')?0.85:0.55});
    marker.bindTooltip(`<b>${esc(r.gu)} ${esc(r.label)}</b><br>${result?`변화 ${val(result.delta)}`:`${percentileLabel()} ${val(r.value)}`}<br>추정인구 ${n(r.population)}명`);
    marker.on('click',()=>selectOrigin(r.id,true));marker.addTo(originLayer);markers.set(r.id,marker);
  }
  if(state.selected){const r=label(state.selected);if(r)L.circleMarker([r.lat,r.lon],{radius:11,color:'#3439ad',weight:2,fillColor:'#5054d8',fillOpacity:.15,interactive:false}).addTo(selectedLayer);}
  if(state.page==='simulation'){
    const ids=new Set(state.candidates.map(c=>c.market_id));
    L.geoJSON(state.geo.markets,{filter:f=>ids.has(f.properties.id),style:f=>({color:f.properties.id===state.candidate?.market_id?'#e18b3e':'#8d8ee5',weight:f.properties.id===state.candidate?.market_id?2.4:1,fillColor:f.properties.id===state.candidate?.market_id?'#f5ba74':'#a3a2ef',fillOpacity:.25}),onEachFeature:(f,l)=>{l.bindTooltip(`상권 ${esc(f.properties.id)} · 입점 후보`);l.on('click',()=>chooseCandidate(f.properties.id));}}).addTo(marketLayer);
    if(state.candidate) L.circleMarker([state.candidate.latitude,state.candidate.longitude],{radius:7,color:'#fff',weight:2,fillColor:'#df8d43',fillOpacity:1}).bindTooltip(`입점 기준점 · ${esc(state.candidate.market_id)}`).addTo(selectedLayer);
  }
  $('#map-caption').textContent=state.page==='simulation'?'도달 가능한 상권 · 입점 시나리오':`${percentileLabel()} · 하위 10%`;
  $('#map-legend').innerHTML=state.page==='simulation'?`<div class="legend-title">${state.result?'입점 전후 접근성 변화':'입점 후보 상권'}</div><div class="legend-row">${state.result?'<span><i class="legend-dot" style="background:#258d7c"></i>개선</span><span><i class="legend-dot" style="background:#cc6576"></i>감소</span><span><i class="legend-dot" style="background:#b7bfd2"></i>변화 없음</span>':'<span><i class="legend-dot"></i>인구클러스터</span>'}<span><i class="legend-dot" style="background:#df8d43"></i>입점 지점</span></div>`:`<div class="legend-title">${esc(percentileLabel())}</div><div class="legend-row"><span><i class="legend-dot"></i>하위 10% · 동점 포함</span>${!state.weakOnly?'<span><i class="legend-dot" style="background:#bac3d7"></i>그 외</span>':''}</div><div class="hint">보라색이 진할수록 선택 강조 · 원점수 낮을수록 취약</div>`;
}

function renderMapLeft() {
  const d=state.data;
  $('#left-content').innerHTML=`<section class="section"><div class="eyebrow">취약권역 진단</div><div class="section-head"><h2>우선 검토 클러스터</h2><button class="icon-btn" id="reset-filters" aria-label="검색 필터 초기화">↻</button></div>
  <div class="two-stats"><div><strong>${n(d.weak_count)}</strong><span>하위권 클러스터</span></div><div><strong>${n(d.weak_population)}</strong><span>해당 추정인구 · 명</span></div></div>
  <div class="segmented" aria-label="분석 범위"><button id="mode-single" class="${state.mid!=='all'?'active':''}" aria-pressed="${state.mid!=='all'}">업종별 접근성</button><button id="mode-all" class="${state.mid==='all'?'active':''}" aria-pressed="${state.mid==='all'}">전체 업종 종합</button></div>
  ${state.mid==='all'?`<label class="field"><span>종합 산정 방식</span><select id="aggregate">${options([['percentile','업종별 백분위 합 · 기본'],['raw','접근성 원점수 합 · 참고']],state.aggregate)}</select></label><p class="hint">${state.aggregate==='raw'?'v3 원점수는 같은 공급 배분 단위지만, 합산 시 점포 공급이 많은 업종의 영향이 커질 수 있습니다.':'각 업종 안에서 백분위로 환산한 뒤 26개 업종을 동일 비중으로 합산합니다.'}</p>`:`<label class="field"><span>업종 카테고리</span><select id="category">${industryOptions(state.mid)}</select></label>`}
  <label class="field"><span>클러스터 찾기</span><input id="search" type="search" value="${esc(state.search)}" placeholder="행정동 · 클러스터 번호" autocomplete="off"></label>
  <label class="field"><span>자치구</span><select id="district">${options([['all','서울 전체'],...state.meta.districts.map(g=>[g,g])],state.district)}</select></label>
  <p class="hint">서울 전체 인구클러스터 기준 10백분위 이하<br>경계 동점 포함 ${dec(d.weak_share)}% · ${n(d.valid_count)}개 중 ${n(d.weak_count)}개</p></section>
  <section class="section"><h3>지도 표시</h3><label class="check"><input id="weak-only" type="checkbox" ${state.weakOnly?'checked':''}>하위 10% 클러스터만 보기</label><label class="check"><input id="background-map" type="checkbox" ${tiles?'checked':''}>도로 배경지도 · 온라인</label><p class="hint">경계·클러스터 지도는 오프라인에서도 표시됩니다.</p></section>
  <section class="section"><div class="list-header">접근성이 낮은 순서 <span id="list-count"></span></div><div id="cluster-list" class="cluster-list"></div><div id="list-footer" class="list-footer"></div></section>`;
  $('#mode-single').onclick=()=>changeCategory('22');$('#mode-all').onclick=()=>changeCategory('all');
  $('#category')?.addEventListener('change',e=>changeCategory(e.target.value));
  $('#aggregate')?.addEventListener('change',e=>{state.aggregate=e.target.value;changeCategory('all');});
  $('#district').onchange=e=>{state.district=e.target.value;refreshFiltered();};
  $('#search').oninput=e=>{state.search=e.target.value.trim();refreshFiltered();};
  $('#weak-only').onchange=e=>{state.weakOnly=e.target.checked;refreshFiltered();};
  $('#background-map').onchange=e=>toggleTiles(e.target.checked);
  $('#reset-filters').onclick=()=>{state.search='';state.district='all';state.weakOnly=true;renderMapLeft();drawMap();map.fitBounds(boundaries.getBounds());};
  renderList();
}
function refreshFiltered(){
  const rows=listRecords();
  if(!rows.some(r=>r.id===state.selected)){state.selected=rows[0]?.id||null;renderDetail();}
  renderList();drawMap();
}
function toggleTiles(on){
  if(on){tiles=L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'}).addTo(map);boundaries.setStyle({fillOpacity:0.06});tiles.once('tileerror',()=>toast('온라인 배경지도를 불러오지 못했습니다. 경계 지도는 계속 사용할 수 있습니다.'));}
  else if(tiles){map.removeLayer(tiles);tiles=null;boundaries.setStyle({fillOpacity:1});}
}
function renderList(){
  const rows=listRecords();$('#list-count').textContent=`${n(rows.length)}개`;
  $('#cluster-list').innerHTML=rows.length?rows.slice(0,120).map((r,i)=>`<button class="cluster-row ${r.id===state.selected?'selected':''}" data-origin="${esc(r.id)}"><span class="rank">${i+1}</span><span class="cluster-name">${esc(r.gu)} ${esc(r.dong)}<small>클러스터 ${esc(shortId(r.id))} · ${n(r.population)}명</small></span><span class="cluster-value">${dec(r.percentile)}<small> 백분위</small></span></button>`).join(''):'<div class="empty">조건에 맞는 클러스터가 없습니다.</div>';
  $('#list-footer').textContent=rows.length>120?'목록은 앞 120개 표시 · 검색으로 좁혀보세요.':'지도 또는 목록에서 클러스터를 선택하세요.';
  $$('[data-origin]',$('#cluster-list')).forEach(el=>el.onclick=()=>selectOrigin(el.dataset.origin,true));
}

async function changeCategory(mid){
  const token=++categoryRequest;state.mid=mid;loading(true,'업종별 취약 클러스터를 계산하는 중');
  try{const data=await api(`category?mid=${mid}&aggregate=${state.aggregate}`);if(token!==categoryRequest)return;state.data=data;
    const visible=listRecords();if(!visible.some(r=>r.id===state.selected))state.selected=visible[0]?.id||null;
    if(state.page==='map'){renderMapLeft();drawMap();await renderDetail();}
  }catch(e){toast(e.message);}finally{if(token===categoryRequest)loading(false);}
}

async function selectOrigin(id,pan=false){
  state.selected=id;state.result=null;
  if(pan){const r=label(id);if(r)map.setView([r.lat,r.lon],Math.max(map.getZoom(),13),{animate:false});}
  if(state.page==='map'){renderList();drawMap();await renderDetail();}
  if(state.page==='simulation'){renderSimulationLeft();await loadCandidates();}
}

async function renderDetail(){
  if(!state.selected){$('#right-content').innerHTML='<div class="section"><div class="eyebrow">선택한 인구클러스터</div><h2>지역을 선택하세요</h2><p class="subtext">지도 또는 왼쪽 목록에서 분석할 인구클러스터를 선택할 수 있습니다.</p></div>';return;}
  const token=++detailRequest,id=state.selected,mid=state.mid,r=label(id);
  $('#right-content').innerHTML=`<section class="section"><div class="eyebrow">선택한 인구클러스터</div><h2>${esc(r.gu)} ${esc(r.dong)}</h2><p class="subtext">클러스터 ${esc(shortId(id))}</p><div class="hint">설명 변수를 불러오는 중…</div></section>`;
  try{
    const d=await api(`detail?origin=${encodeURIComponent(id)}&mid=${mid}&aggregate=${state.aggregate}`);
    if(token!==detailRequest||state.page!=='map')return;
    const all=mid==='all';
    $('#right-content').innerHTML=`<section class="section"><div class="eyebrow">선택한 인구클러스터</div><h2 class="detail-title">${esc(r.gu)} ${esc(r.dong)}</h2><span class="tag ${r.weak?'':'soft'}">${r.weak?'하위 10% · 동점 포함':'현재 선택 클러스터'}</span><p class="subtext" style="margin-top:9px">클러스터 ${esc(shortId(id))} · ${n(d.grid_count)}개 격자</p>
    <div class="big-number">${dec(r.percentile)}<small> 백분위</small></div><p class="subtext">${esc(percentileLabel())} · 낮을수록 접근성 취약</p><div class="meter"><span style="width:${Math.min(100,r.percentile)}%"></span></div><p class="hint">${all?(state.aggregate==='raw'?'원점수 합':'백분위 합'):'접근성 원점수'} ${val(r.value)}<br>하위 10% 경계값 ${val(state.data.threshold)}</p>
    <div class="stats-grid" style="margin-top:17px"><div><span>추정인구</span><strong>${n(d.population)}명</strong></div><div><span>55세 이상 추정</span><strong>${n(d.age55plus)}명</strong></div><div><span>장애인 추정</span><strong>${n(d.disabled)}명</strong></div><div><span>복지 대상 추정</span><strong>${n(d.welfare)}명</strong></div></div><p class="hint">대상 집단은 서로 중복될 수 있습니다.</p>
    <button class="primary-button" id="go-sim">이 지역의 입점 시뮬레이션 →</button></section>
    <section class="section"><h3>선정 근거 · 관측 변수</h3><p class="hint">${r.weak?'서울 전체의 동일 기준 10백분위 이하로 선정됐습니다.':'현재 기준에서 하위 10%에 해당하지 않습니다.'}</p>${d.reasons.map(t=>`<p class="reason">${esc(t)}</p>`).join('')}${!all?'<p class="hint">변수 비교는 낮은 접근성을 해석하는 근거이며, 인과 기여율을 뜻하지 않습니다.</p>':''}
    ${d.review?'<div class="callout warn">모형 민감도 검토 대상: 일부 업종 또는 선택 업종에서 잠재수요가 1명 상당 미만인 점포의 기여가 큽니다.</div>':''}</section>
    ${d.metrics.length?`<section class="section"><h3>서울 중앙값과 비교</h3>${d.metrics.map(metricHtml).join('')}<div class="hint">매력도 = Σ(H×M), 경쟁 수요 = Σ(H×Q)<br>서울 중앙값: 동일 업종 · 유효 후보가 있는 거주지<br>잠재수요는 실제 방문자 수가 아닌 모형 배분값</div><details><summary>계수와 계산 근거</summary><p>출발 자치구×업종 α=${val(d.alpha)}, β=${val(d.beta)}<br>유효거리 = max(보행거리, 10m)<br>v3 접근성 = Σ 선택확률 × (점포 공급 / 배분 잠재수요)<br>대표점 보행망 연결거리 ${dec(d.snap_m)}m</p>${(d.top_stores||[]).map(s=>`<div class="top-store"><b>${esc(s.market_id==='__OUTSIDE__'?'상권 외 점포':s.market_id)}</b> · ${dec(s.distance_m)}m<br>점포 ${esc(s.shop_id)}<br>Q ${val(s.potential_demand_at_store)} · 접근성 기여 ${val(s.accessibility_contribution)}</div>`).join('')}</details></section>`:''}
    <section class="section"><h3>업종별 접근성 백분위</h3><p class="hint">낮은 업종부터 표시 · 선택하면 해당 업종으로 이동</p>${d.breakdown.map(b=>`<button class="breakdown" data-mid="${esc(b.mid)}"><span>${esc(b.name)}</span><span class="breakdown-track"><i style="width:${Math.min(100,b.percentile)}%"></i></span><strong>${dec(b.percentile)}</strong></button>`).join('')}</section>`;
    $('#go-sim').onclick=()=>{if(state.mid!=='all')state.simMid=state.mid;navigate('simulation');};
    $$('[data-mid]',$('#right-content')).forEach(el=>el.onclick=()=>changeCategory(el.dataset.mid));
  }catch(e){if(token===detailRequest)$('#right-content').innerHTML=`<div class="section"><div class="error-block">${esc(e.message)}</div></div>`;}
}
function metricHtml(m){
  const max=Math.max(m.value||0,m.median||0,1)*1.1;
  return `<div class="metric"><div class="metric-head"><span>${esc(m.label)}</span><span class="metric-value">${dec(m.value)} <small>${esc(m.unit)}</small></span></div><div class="metric-bars"><span>선택</span><span class="metric-track"><span style="width:${Math.min(100,(m.value||0)/max*100)}%"></span></span><span class="number">${dec(m.value)}</span><span>서울</span><span class="metric-track reference"><span style="width:${Math.min(100,(m.median||0)/max*100)}%"></span></span><span class="number">${dec(m.median)}</span></div></div>`;
}

function invalidateSimulation(){++simulationRequest;state.result=null;renderSimResult();drawMap();}
function renderSimulationLeft(){
  const r=label(state.selected);
  $('#left-content').innerHTML=`<section class="section"><div class="eyebrow">입점 시나리오</div><h2>공급을 더하면<br>무엇이 달라질까요?</h2><p class="subtext" style="margin-top:10px">도달 가능한 상권에 신규 점포를 가정하고 주민 접근성 변화를 비교합니다.</p><div class="selected-origin"><span class="step-label">01 · 평가할 인구클러스터</span><strong>${r?`${esc(r.gu)} ${esc(r.dong)}`:'지도에서 선택'}</strong><span class="subtext">${r?`클러스터 ${esc(shortId(r.id))} · ${n(r.population)}명`:''}</span></div><p class="hint">지도에서 다른 인구클러스터를 눌러 바꿀 수 있습니다.</p>
    <label class="field"><span>02 · 추가할 업종</span><select id="sim-category">${industryOptions(state.simMid)}</select></label>
    <label class="field"><span>03 · 도달 가능한 상권</span><select id="sim-market"><option>후보 상권을 불러오는 중…</option></select></label><div id="candidate-note" class="hint"></div>
    <label class="field"><span>04 · 추가 점포 수</span><input id="sim-count" type="number" min="0" max="20" step="1" value="1"></label><div class="range-row"><button data-count="1">1개</button><button data-count="3">3개</button><button data-count="5">5개</button><button data-count="10">10개</button></div>
    <label class="field"><span>점포당 매력도 가정</span><input id="sim-attractiveness" type="number" min="0.000001" max="1000000000" step="any" placeholder="기본값 자동 설정"></label><div id="attractiveness-note" class="hint"></div>
    <button id="run-simulation" class="primary-button" disabled>시뮬레이션 실행 →</button><button id="reset-simulation" class="secondary-button wide" style="margin-top:8px">결과 초기화</button>
    <div class="callout">신규 점포는 상권 안 기준점에 같은 위치로 입점한다고 가정합니다. 기준점까지의 기존 OSM 보행거리를 사용하며 점포당 공급은 1입니다.</div></section>
    <section class="section"><h3>계산에 포함되는 변화</h3><p class="reason">신규·기존 점포의 선택확률과 배분 잠재수요를 다시 계산합니다.</p><p class="reason">선택 지역 외 주민에게 생기는 개선과 감소도 함께 표시합니다.</p><p class="hint">기준 인구·계수는 고정합니다. 상권 중심점이나 임의 위치 입점을 의미하지 않습니다.</p></section>`;
  $('#sim-category').onchange=e=>{state.simMid=e.target.value;invalidateSimulation();loadCandidates();};
  $('#sim-market').onchange=e=>chooseCandidate(e.target.value);
  $$('[data-count]').forEach(b=>b.onclick=()=>{$('#sim-count').value=b.dataset.count;invalidateSimulation();});
  $('#sim-count').oninput=invalidateSimulation;$('#sim-attractiveness').oninput=invalidateSimulation;
  $('#run-simulation').onclick=runSimulation;$('#reset-simulation').onclick=()=>{invalidateSimulation();toast('시뮬레이션 결과를 초기화했습니다.');};
  renderSimResult();
}
async function loadCandidates(){
  const token=++candidatesRequest;++simulationRequest;state.candidates=[];state.candidate=null;state.result=null;drawMap();
  if(!state.selected){$('#sim-market').innerHTML='<option>먼저 인구클러스터를 선택하세요</option>';return;}
  $('#sim-market').innerHTML='<option>후보 상권을 불러오는 중…</option>';$('#run-simulation').disabled=true;
  try{const data=await api(`candidates?origin=${encodeURIComponent(state.selected)}&mid=${state.simMid}`);if(token!==candidatesRequest||state.page!=='simulation')return;state.candidates=data;
    $('#sim-market').innerHTML=data.length?options(data.map(c=>[c.market_id,`${c.market_id} · ${n(c.distance_m)}m · 기존 ${c.existing_count}개`]),data[0].market_id):'<option>도달 가능한 상권이 없습니다</option>';
    if(data.length)chooseCandidate(data[0].market_id);else{$('#candidate-note').textContent='보행 1,900m 안에서 상권에 연결된 후보 지점이 없습니다.';renderSimResult();drawMap();}
  }catch(e){if(token!==candidatesRequest)return;$('#sim-market').innerHTML='<option>후보 조회 실패</option>';toast(e.message);}
}
function chooseCandidate(market){
  const c=state.candidates.find(x=>x.market_id===market);if(!c)return;
  state.candidate=c;invalidateSimulation();$('#sim-market').value=market;
  $('#candidate-note').innerHTML=`보행거리 <b>${n(c.distance_m)}m</b> · 같은 업종 ${n(c.existing_count)}개<br>입점 기준점 ${esc(c.shop_id)}`;
  $('#sim-attractiveness').value=Number(c.default_attractiveness.toPrecision(12));
  $('#attractiveness-note').textContent=`기본값: ${c.attractiveness_basis} · 사용자 조정 가능`;
  $('#run-simulation').disabled=false;drawMap();
}
async function runSimulation(){
  if(!state.selected||!state.candidate||state.busy)return;
  const count=Number($('#sim-count').value),attractiveness=Number($('#sim-attractiveness').value);
  if(!Number.isInteger(count)||count<0||count>20){toast('추가 점포 수를 0~20 사이의 정수로 입력하세요.');return;}
  if(!Number.isFinite(attractiveness)||attractiveness<=0||attractiveness>1e9){toast('점포 매력도를 0 초과 10억 이하로 입력하세요.');return;}
  const token=++simulationRequest;state.busy=true;$('#run-simulation').disabled=true;$('#run-simulation').textContent='선택확률·수요를 다시 계산하는 중…';loading(true,'신규·기존 점포의 수요와 접근성을 다시 계산하는 중');
  const request={origin:state.selected,mid:state.simMid,market:state.candidate.market_id,shop:state.candidate.shop_id,count,attractiveness};
  try{const result=await api('simulate',request);if(token!==simulationRequest||state.page!=='simulation')return;state.result=result;renderSimResult();drawMap();}
  catch(e){toast(e.message);}finally{state.busy=false;loading(false);const b=$('#run-simulation');if(b){b.disabled=!state.candidate;b.textContent='시뮬레이션 실행 →';}}
}
function renderSimResult(){
  if(state.page!=='simulation')return;
  const r=label(state.selected),d=state.result;
  if(!d){$('#right-content').innerHTML=`<section class="section"><div class="eyebrow">시나리오 결과</div><h2>입점 전후 비교</h2><p class="subtext" style="margin-top:9px">${r?`${esc(r.gu)} ${esc(r.dong)} · ${industry(state.simMid)}`:'평가할 인구클러스터를 먼저 선택하세요.'}</p><div class="candidate-empty">상권과 업종, 점포 수를 설정한 뒤<br>시뮬레이션을 실행하세요.</div><div class="callout">현재 화면에는 기준 접근성만 표시됩니다. 결과가 나오면 지도에서 개선·감소 지역을 확인할 수 있습니다.</div></section>`;return;}
  $('#right-content').innerHTML=`<section class="section"><div class="eyebrow">시나리오 결과</div><h2 class="detail-title">${esc(r.gu)} ${esc(r.dong)}</h2><span class="tag soft">${industry(d.mid)} +${d.count}개</span><p class="result-stamp">확률 합계 · 수요 보존 검증 통과</p><div class="comparison"><div><span>현재 접근성</span><strong>${val(d.before)}</strong></div><span>→</span><div><span>입점 후 접근성</span><strong>${val(d.after)}</strong></div></div><div class="result-delta ${d.delta<0?'negative':''}">${d.delta>=0?'+':''}${val(d.delta)}${d.percent_change==null?'':` (${d.percent_change>=0?'+':''}${dec(d.percent_change)}%)`}</div><p class="hint">선택 업종 원점수 · 기준 인구와 계수 고정<br>입점 가정: 상권 ${esc(d.market_id)} 내 기준점</p>
    ${d.review?'<div class="callout warn">입점 후에도 낮은 점포 잠재수요에 따른 원점수 민감도 검토가 필요합니다.</div>':''}</section>
    <section class="section"><h3>서울 주민에게 미치는 영향</h3><div class="result-grid"><div><span>접근성 개선 인구<small>${n(d.improved_clusters)}개 인구클러스터</small></span><strong style="color:var(--green)">${n(d.improved_population)}명</strong></div><div><span>접근성 감소 인구<small>${n(d.declined_clusters)}개 인구클러스터</small></span><strong style="color:var(--red)">${n(d.declined_population)}명</strong></div><div><span>무접근 해소 인구<small>접근성 0 → 양수 · 개선 인구에 포함</small></span><strong>${n(d.recovered_population)}명</strong></div></div><p class="hint">선택 업종 · 서울 전체 인구클러스터 고정 범위<br>변화 판정: 상대 허용오차 10⁻⁸ · 절대 문턱 없음</p>${Math.abs(d.percent_change||0)>1000?'<div class="callout warn">기준 접근성이 매우 작아 변화율이 크게 나타납니다. 원점수와 개선 인구를 함께 확인하세요.</div>':''}</section>
    <section class="section"><h3>접근성이 개선된 취약계층</h3><div class="result-grid">${[['age55plus','55세 이상'],['disabled','장애인'],['welfare','복지 대상']].map(([key,title])=>`<div><span>${title}<small>개선 지역의 추정인구</small></span><strong style="color:var(--green)">${d.improved_vulnerable_population?.[key]==null?'자료 없음':`약 ${n(d.improved_vulnerable_population[key])}명`}</strong></div>`).join('')}</div><p class="hint">선택 업종 · 서울 전체에서 접근성이 개선된 인구클러스터의 집단별 추정인구를 합산했습니다.<br>집단 간 중복이 있어 합계 인원은 제공하지 않습니다. 실제 이용 증가 인원이 아닌 모형상 개선 지역의 추정인구입니다.</p></section>
    <section class="section"><h3>신규 점포의 잠재수요</h3><div class="big-number" style="font-size:31px">${d.new_store_demands.length?dec(d.new_store_demands[0]):'—'}<small> 명 상당 / 점포</small></div><p class="hint">동일 위치·동일 매력도 ${d.count}개 점포를 가정<br>실제 방문자·매출·수익 예측과 구분하세요.</p><details><summary>실행 설정과 검증값</summary><p>기준 실행: ${esc(state.meta.run_id)}<br>점포당 매력도: ${val(d.attractiveness)}<br>신규점포 공급: 각 1<br>최대 확률오차: ${val(d.audit.probability_max_error)}<br>수요 보존 오차: ${val(d.audit.demand_conservation_error)}</p></details><button class="secondary-button wide" id="export-result" style="margin-top:17px">시나리오 결과 저장 · JSON</button></section>`;
  $('#export-result').onclick=()=>{const blob=new Blob([JSON.stringify({baseline:state.meta.run_id,...d},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`scenario-${d.market_id}-${d.mid}-${d.count}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
}

function renderGuide(){
  const districtPaths=state.geo.districts.features.map(f=>{const coords=f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.coordinates;return coords.map(poly=>`<path d="${poly.map(ring=>ring.map((p,i)=>`${i?'L':'M'}${((p[0]-126.75)*650).toFixed(1)},${((37.72-p[1])*850).toFixed(1)}`).join(' ')+'Z').join(' ')}"/>`).join('');}).join('');
  const points=state.data.records.filter(r=>r.weak).map(r=>`<circle cx="${((r.lon-126.75)*650).toFixed(1)}" cy="${((37.72-r.lat)*850).toFixed(1)}" r="2"/>`).join('');
  $('#guide-page').innerHTML=`<section class="guide-hero"><div class="eyebrow">분석 안내</div><h1>우리 동네 생활서비스,<br>얼마나 가까이 닿아 있나요?</h1><p>서울의 인구클러스터별 보행 접근성을 비교하고, 접근성이 낮은 지역의 공급·거리·경쟁 수요를 살펴봅니다. 신규 점포 입점에 따른 주민 영향도 함께 확인할 수 있습니다.</p></section>
  <section class="guide-section"><div class="guide-heading"><h2>대시보드 사용방법</h2><span>실제 클러스터 위치 · ${esc(industry(state.mid))} 기준 지도 예시</span></div><div class="guide-preview"><div class="preview-header"><span>⌖ 서울 생활서비스 접근성</span><span>취약권역 지도</span></div><div class="preview-body"><div class="preview-side"><h3>우선 검토 클러스터</h3><div class="preview-select">업종별 접근성　 /　전체 업종</div><div class="preview-select">카테고리 선택 ▾</div><div class="preview-list">① 하위 10% 클러스터</div><div class="preview-list">② 지역 검색 · 자치구 선택</div><div class="preview-list">③ 접근성이 낮은 순서</div></div><div class="preview-map"><svg viewBox="0 0 420 330" role="img" aria-label="실제 서울 자치구 경계와 현재 하위권 인구클러스터의 위치">${districtPaths}${points}</svg></div><div class="preview-side"><div class="eyebrow">선택한 인구클러스터</div><h3>선정 근거와 변수 비교</h3><div class="preview-list">유효 선택 점포 수</div><div class="preview-list">OSM 보행거리</div><div class="preview-list">선택확률 가중 매력도·경쟁 수요</div><div class="preview-list">업종별 접근성 백분위</div></div></div></div>
  <div class="guide-steps"><article class="guide-step"><span class="step-number">1</span><h3>카테고리를 선택하세요</h3><p>선택 업종의 접근성이 10백분위 이하인 인구클러스터를 확인합니다.</p></article><article class="guide-step"><span class="step-number">2</span><h3>지도에서 지역을 고르세요</h3><p>목록 또는 지도를 누르면 추정인구와 접근성 설명 변수를 보여줍니다.</p></article><article class="guide-step"><span class="step-number">3</span><h3>전체 업종을 함께 살펴보세요</h3><p>백분위 합산을 기본으로, 원점수 합산도 선택할 수 있습니다.</p></article><article class="guide-step"><span class="step-number">4</span><h3>입점 효과를 비교하세요</h3><p>도달 가능한 상권에 업종·점포 수를 설정하고 개선·감소 인구를 비교합니다.</p></article></div></section>
  <section class="guide-section guide-columns"><article class="guide-box"><div class="eyebrow">선정 기준</div><h3>하위 10%는 어떻게 정하나요?</h3><p>추정인구가 0보다 크고 접근성 값이 있는 서울 인구클러스터를 대상으로 합니다. 10백분위 경계값 이하를 선택하며, 경계에서 동점인 클러스터를 모두 포함합니다. 따라서 표시되는 비율은 정확히 10%를 넘을 수 있습니다. 자치구 검색은 서울 기준 선정을 유지합니다. 이전 탐색 HTML의 기준선 취약 표시는 하위 20%이며, 이 대시보드는 요청한 하위 10%를 사용합니다.</p><div class="formula">접근성 낮음 → 생활서비스 접근성 취약</div></article><article class="guide-box"><div class="eyebrow">종합 비교</div><h3>전체 업종 종합지수</h3><p>기본값은 업종별 접근성을 백분위로 환산한 뒤 합산합니다. ${state.meta.industries.length}개 업종에 같은 비중을 부여합니다. 원점수 합산은 같은 공급 배분 단위를 더합니다. 업종별 점포 공급 규모가 달라 일부 업종의 영향이 커질 수 있어 백분위 합산과 구분해 제공합니다. 결측값은 0으로 바꾸지 않습니다.</p><div class="formula">종합 접근성 = Σ 업종별 접근성 백분위</div></article><article class="guide-box"><div class="eyebrow">분석 방법</div><h3>공급·거리·경쟁 수요를 함께 반영</h3><p>OSM 보행망 1,900m 이내 점포를 후보로 두고, 학습된 매력도·거리 계수로 선택확률과 점포 잠재수요를 계산합니다. 접근성은 선택확률과 점포 공급/수요 비율의 곱을 합산합니다. 거리는 선택확률 안에서 반영하며 마지막에 다시 곱하지 않습니다. 공급은 점포당 1이며 거주지 대표점으로 계산합니다.</p><div class="formula">Aᵢ = Σⱼ Hᵢⱼ × Sⱼ / Qⱼ</div></article><article class="guide-box"><div class="eyebrow">시뮬레이션 가정</div><h3>실제 거리 자료가 있는 지점에 입점</h3><p>선택 인구클러스터에서 도달 가능한 상권의 점포 위치 중 가장 가까운 곳을 기준점으로 사용합니다. 추가 점포는 이 위치와 매력도를 공유합니다. 기존·신규 점포의 잠재수요를 모두 다시 계산하므로 일부 주민의 접근성이 감소할 수도 있습니다.</p><div class="formula">위치 + 업종 + 점포 수 + 매력도 → 주민 영향</div></article></section>
  <div class="callout warn">이 결과는 모형에 따른 접근성 진단입니다. 변수 비교를 인과 기여율로 해석하지 않으며, 원점수 민감도 표시가 있는 지역은 계산 근거를 함께 검토하세요. 인구의 취약집단 추정치는 서로 중복될 수 있습니다.</div>
  <div class="guide-footer"><span>기준 실행 ${esc(state.meta.run_id)} · 인구클러스터 ${n(state.meta.origin_count)}개 · 상권 ${n(state.meta.market_count)}개</span><span><a href="https://leafletjs.com/reference.html" target="_blank" rel="noopener">지도 라이브러리 문서</a> · <button id="guide-to-map" class="secondary-button">취약권역 지도로 이동 →</button></span></div>`;
  $('#guide-to-map').onclick=()=>navigate('map');
}

async function navigate(page){
  if(!['map','simulation','guide'].includes(page))page='map';
  ++detailRequest;++candidatesRequest;++simulationRequest;state.page=page;location.hash=page;
  $$('.nav-item').forEach(b=>{b.classList.toggle('active',b.dataset.page===page);if(b.dataset.page===page)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
  $('#workspace').hidden=page==='guide';$('#guide-page').hidden=page!=='guide';
  if(page==='guide'){renderGuide();return;}
  map.invalidateSize();
  if(page==='map'){renderMapLeft();drawMap();await renderDetail();}
  if(page==='simulation'){state.result=null;renderSimulationLeft();await loadCandidates();}
}

async function boot(){
  try{
    const [meta,geo,data]=await Promise.all([api('meta'),api('geography'),api('category?mid=22')]);
    state.meta=meta;state.geo=geo;state.data=data;state.selected=data.records.filter(r=>r.weak).sort((a,b)=>a.value-b.value)[0]?.id||data.records[0]?.id;
    $('#run-date').textContent=`v3 · ${meta.created_at.slice(0,10).replaceAll('-','.')}`;
    initMap();$$('.nav-item').forEach(b=>b.onclick=()=>navigate(b.dataset.page));
    $('.brand').onclick=e=>{e.preventDefault();navigate('map');};
    await navigate(location.hash.slice(1)||'map');loading(false);
    window.addEventListener('hashchange',()=>{const page=location.hash.slice(1)||'map';if(page!==state.page)navigate(page);});
  }catch(e){loading(false);$('#left-content').innerHTML='<div class="section"><h2>데이터 연결 확인</h2><p class="subtext">로컬 분석 서버를 실행한 뒤 새로고침하세요.</p></div>';$('#right-content').innerHTML=`<div class="section"><div class="error-block">${esc(e.message)}</div></div>`;toast(e.message);}
}
boot();
