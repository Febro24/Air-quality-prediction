'use strict';
const $ = s => document.querySelector(s);
const colors = {'Good':'#639568','Satisfactory':'#939b43','Moderate':'#bd9134','Poor':'#cd794b','Very Poor':'#bb5c58','Severe':'#885169','No data':'#89978d'};
const names = {'PM2.5':'Fine particulate matter','PM10':'Coarse particulate matter','NO2':'Nitrogen dioxide','CO':'Carbon monoxide','SO2':'Sulfur dioxide','O3':'Ozone'};
const titles = {
overview:['Overview','A clearer view of your air.','Understand pollution patterns. Explore cities. Make data-informed decisions.'],
analytics:['Pollutant analytics','The details behind the index.','Explore concentrations, seasonal patterns, and relationships with AQI.'],
prediction:['AQI prediction','From concentrations to clarity.','Explore an air quality scenario with a model trained on historical observations.'],
explorer:['Data explorer','Every observation, in focus.','Inspect daily readings across Indian cities and export your selection.'],
model:['Model performance','Confidence begins with transparency.','Measured performance on held-out dates, with an open view of the methodology.']
};
let dashboard, metadata, metrics, page = 1, total = 0, dataVersion = 0, observationVersion = 0;
const fmt = (n, digits=0) => n == null ? '—' : Number(n).toLocaleString('en-IN',{maximumFractionDigits:digits});
const esc = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const badge = label => '<span class="badge" style="--band:'+ (colors[label]||colors['No data']) +'">'+esc(label)+'</span>';
const params = () => {const p=new URLSearchParams(); if($('#city').value)p.set('city',$('#city').value); if($('#year').value)p.set('year',$('#year').value); return p;};
async function api(path, options) {
  const response = await fetch(path,options);
  if(!response.ok) {let message='Request failed ('+response.status+').'; try {const body=await response.json();if(typeof body.detail==='string')message=body.detail;else if(Array.isArray(body.detail))message=body.detail.map(d=>d.loc.slice(1).join('.')+': '+d.msg).join('; ');}catch{} throw new Error(message);}
  return response.json();
}
function showError(error){$('#global-error').textContent=error.message||'Unable to load data. Please retry.';$('#global-error').hidden=false;}
function route() {
  let view=location.hash.slice(1)||'overview';if(!titles[view])view='overview';
  document.querySelectorAll('.view').forEach(el=>el.hidden=el.id!=='view-'+view);
  document.querySelectorAll('.nav-link').forEach(el=>{el.classList.toggle('active',el.dataset.view===view); if(el.dataset.view===view)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');});
  $('#breadcrumb').textContent=titles[view][0];$('#page-title').textContent=titles[view][1];$('#page-description').textContent=titles[view][2];
  document.title=titles[view][0]+' · AirScope';
  $('.filterbar').hidden=view==='model';
  if(view==='model'&&dashboard)loadComparison();
  if(view==='explorer'&&dashboard)loadObservations().catch(showError);
}
function kpi(label,value,unit,foot,featured=false,icon='↗'){return '<article class="kpi'+(featured?' featured':'')+'"><div class="kpi-label">'+label+'<span class="kpi-icon">'+icon+'</span></div><div class="kpi-value">'+value+'<small>'+unit+'</small></div><div class="kpi-foot">'+foot+'</div></article>';}
function chart(target,rows,series) {
  const populated=rows.some(r=>series.some(s=>r[s.key]!=null));
  if(!populated){$(target).innerHTML='<div class="empty-state">No observations available for this selection.</div>';return;}
  const W=650,H=220,left=42,right=12,top=16,bottom=34;
  const values=rows.flatMap(r=>series.map(s=>r[s.key]).filter(v=>v!=null));
  const max=Math.max(50,Math.ceil(Math.max(...values)/50)*50);
  const x=i=>left+(rows.length===1?.5:i/(rows.length-1))*(W-left-right);
  const y=v=>top+(1-v/max)*(H-top-bottom);
  let svg='<svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="Monthly trend chart"><title>Monthly values for the selected city and period</title>';
  for(let i=0;i<=4;i++){const v=max*i/4;svg+='<line x1="'+left+'" x2="'+(W-right)+'" y1="'+y(v)+'" y2="'+y(v)+'" stroke="#edf1ee" stroke-dasharray="3 4"/><text x="'+(left-12)+'" y="'+(y(v)+3)+'" text-anchor="end" fill="#9ba99f" font-size="9">'+fmt(v)+'</text>';}
  const step=Math.max(1,Math.ceil(rows.length/7));
  rows.forEach((row,i)=>{if(i%step===0||i===rows.length-1){const label=rows.length<=12?new Date(row.month+'-15T00:00:00').toLocaleDateString('en-GB',{month:'short',year:'2-digit'}):row.month;svg+='<text x="'+x(i)+'" y="'+(H-9)+'" text-anchor="middle" fill="#9ba99f" font-size="9">'+label+'</text>';}});
  series.forEach((s,si)=>{
    let segments=[],segment=[];
    rows.forEach((row,i)=>{if(row[s.key]==null){if(segment.length)segments.push(segment);segment=[];}else segment.push({x:x(i),y:y(row[s.key]),row});});if(segment.length)segments.push(segment);
    segments.forEach(points=>{const d=points.map((p,i)=>(i?'L':'M')+p.x+','+p.y).join(' ');
      if(series.length===1)svg+='<path d="'+d+' L'+points.at(-1).x+','+y(0)+' L'+points[0].x+','+y(0)+' Z" fill="'+s.color+'" opacity=".065"/>';
      svg+='<path d="'+d+'" fill="none" stroke="'+s.color+'" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>';
      points.forEach(p=>svg+='<circle cx="'+p.x+'" cy="'+p.y+'" r="'+(rows.length>20?2:3)+'" fill="'+s.color+'"><title>'+p.row.month+' · '+s.label+': '+fmt(p.row[s.key],1)+'</title></circle>');
    });
  });svg+='</svg>';$(target).innerHTML=svg;
}
function renderDashboard() {
  const d=dashboard,s=d.summary;
  $('#record-caption').textContent=fmt(s.records)+' observations · '+fmt(s.cities)+' cities';
  $('#date-range').textContent=s.start?s.start+' — '+s.end:'No observations for this selection';
  $('#kpis').innerHTML=kpi('Average air quality index',fmt(s.mean_aqi,1),'AQI',badge(s.category),true,'◉')+
    kpi('Fine particulate matter',fmt(s.pm25,1),'µg/m³','PM2.5 · observed mean',false,'≋')+
    kpi('Cities in view',fmt(s.cities),'cities','Across selected historical records',false,'⌖')+
    kpi('AQI data coverage',fmt(s.coverage,1),'% ',fmt(s.valid_aqi)+' valid AQI readings',false,'▤');
  chart('#trend-chart',d.trend,[{key:'aqi',label:'AQI',color:'#248c7c'}]);
  chart('#pollutant-chart',d.trend,[{key:'pm25',label:'PM2.5',color:'#248c7c'},{key:'pm10',label:'PM10',color:'#d3a765'}]);
  let cursor=0;const stops=Object.entries(d.distribution).map(([label,count])=>{const start=cursor;cursor+=s.valid_aqi?count/s.valid_aqi*100:0;return colors[label]+' '+start+'% '+cursor+'%';});
  $('#distribution').innerHTML='<div class="donut-wrap"><div class="donut" style="background:'+(s.valid_aqi?'conic-gradient('+stops.join(',')+')':'#edf1ee')+'"><div class="donut-hole"><b>'+fmt(s.valid_aqi)+'</b><span>valid observations</span></div></div></div><div class="distribution-legend">'+Object.entries(d.distribution).map(([label,count])=>'<div class="legend-row"><i class="legend-dot" style="background:'+colors[label]+'"></i>'+label+'<b>'+(s.valid_aqi?fmt(count/s.valid_aqi*100,1):'0')+'%</b></div>').join('')+'</div>';
  const max=Math.max(1,...d.cities.map(c=>c.aqi||0));
  $('#city-table').innerHTML=d.cities.length?d.cities.slice(0,6).map((c,i)=>'<tr><td><span class="rank">'+String(i+1).padStart(2,'0')+'</span>'+esc(c.City)+'</td><td>'+fmt(c.aqi,1)+'</td><td>'+badge(c.category)+'</td><td>'+fmt(c.count)+'</td><td><div class="bar-track" style="--band:'+colors[c.category]+'"><span style="width:'+(c.aqi||0)/max*100+'%"></span></div></td></tr>').join(''):'<tr><td colspan="5">No observations for this selection.</td></tr>';
  $('#pollutant-cards').innerHTML=d.pollutants.map(p=>'<article class="card pollutant-card"><h2 class="chemical">'+p.name+'</h2><p>'+names[p.name]+'</p><div class="value">'+fmt(p.mean,2)+' <small>'+p.unit+'</small></div><p>'+fmt(p.available)+' available readings</p></article>').join('');
  $('#correlations').innerHTML=d.pollutants.map(p=>'<div class="correlation-row"><span>'+p.name+'</span><div class="bar-track" style="--band:'+(p.correlation<0?'#bb895b':'#6caa91')+'"><span style="width:'+Math.abs(p.correlation||0)*100+'%"></span></div><b>'+fmt(p.correlation,3)+'</b></div>').join('');
}
async function loadDashboard() {
  const version=++dataVersion;observationVersion++;
  $('#loading').hidden=false;$('#dashboard-content').hidden=true;$('#global-error').hidden=true;
  const query=params().toString();$('#export').href='/api/export?'+query;
  try {const result=await api('/api/dashboard?'+query);if(version!==dataVersion)return;dashboard=result;renderDashboard();$('#dashboard-content').hidden=false;page=1;route();}
  catch(error){if(version===dataVersion)showError(error);}
  finally{if(version===dataVersion)$('#loading').hidden=true;}
}
async function loadObservations(){
  const version=++observationVersion,p=params();p.set('page',page);
  const result=await api('/api/observations?'+p);
  if(version!==observationVersion)return;total=result.total;
  $('#explorer-total').textContent=fmt(total)+' records';
  $('#observations').innerHTML=result.rows.length?result.rows.map(r=>'<tr><td>'+esc(r.Date)+'</td><td>'+esc(r.City)+'</td>'+['AQI','PM2.5','PM10','NO2','CO','SO2','O3'].map(f=>'<td>'+fmt(r[f],2)+'</td>').join('')+'</tr>').join(''):'<tr><td colspan="9">No observations match these filters.</td></tr>';
  $('#page-count').textContent=page+' / '+Math.max(1,Math.ceil(total/25));
  $('#previous').disabled=page<=1;$('#next').disabled=page*25>=total;
}
function renderModel(){
  const m=metrics;
  $('#model-metrics').innerHTML=kpi('Mean absolute error',fmt(m.mae,2),'AQI','Lower is better',true)+kpi('Root mean squared error',fmt(m.rmse,2),'AQI','Penalizes larger prediction errors')+kpi('Coefficient of determination',fmt(m.r2,3),'R²','Measured on held-out dates')+kpi('Validation observations',fmt(m.test_rows),'rows','Chronological holdout');
  const items=[['Model architecture',m.model+'. Uses six pollutant features: '+m.features.join(', ')+'. 150 boosting rounds, maximum depth 6, learning rate 0.1, random seed 42. Missing readings use medians fitted on training rows only.'],
  ['Temporal validation',fmt(m.train_rows)+' training rows before '+m.cutoff+'. Evaluated on '+fmt(m.test_rows)+' later rows from '+m.cutoff+' through '+m.test_end+'. Dates are not shared between splits.'],
  ['Serving model','After evaluation, a separate model is fitted on all '+fmt(m.production_rows)+' labeled observations. The displayed metrics belong to the held-out evaluation model.'],
  ['Reference baseline','A constant prediction using the training-set mean produces an MAE of '+fmt(m.baseline_mae,2)+' AQI on the same validation rows.'],
  ['Inputs and scope','PM2.5, PM10, NO₂, SO₂ and O₃ are entered in µg/m³. CO is in mg/m³. The model estimates AQI from concentrations, not a future date.'],
  ['Limitations',m.limitations+' Data are not live. No calibrated prediction interval is claimed.']];
  $('#model-details').innerHTML='<div class="method-grid">'+items.map(([h,p])=>'<div class="method-item"><h3>'+h+'</h3><p>'+esc(p)+'</p></div>').join('')+'</div>';
}
function buildForm(){
  $('#prediction-fields').innerHTML=metadata.features.map(f=>'<label>'+f+'<span>'+names[f]+'</span><div class="input-wrap"><input type="number" name="'+f+'" min="0" max="'+(f==='CO'?200:5000)+'" step="any" required inputmode="decimal" placeholder="0.00" aria-label="'+names[f]+'"><span>'+(f==='CO'?'mg/m³':'µg/m³')+'</span></div></label>').join('');
}
$('#prediction-form').addEventListener('submit',async e=>{
  e.preventDefault();$('#prediction-error').hidden=true;const button=$('#predict-button');button.disabled=true;button.textContent='Estimating AQI…';
  try {
    const payload=Object.fromEntries([...new FormData(e.target)].map(([k,v])=>[k,Number(v)]));
    const result=await api('/api/predict',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
    $('#result-content').innerHTML='<div class="result-value" style="--band:'+colors[result.category]+'">'+fmt(result.aqi,1)+'</div><div class="result-label">Estimated Air Quality Index (XGBoost)</div>'+badge(result.category)+'<div class="result-scale"></div><div class="scale-labels"><span>0 · Good</span><span>500+ · Severe</span></div><p>'+esc(result.note)+'</p><p>Validation MAE: <b>'+fmt(result.validation_mae,2)+' AQI</b><br>Average historical error, not a prediction interval.</p>'+(result.outside_training_range.length?'<p class="result-warning">Outside observed training range: '+result.outside_training_range.map(esc).join(', ')+'. Treat this estimate cautiously.</p>':'');
  }catch(error){$('#prediction-error').textContent=error.message;$('#prediction-error').hidden=false;}
  finally{button.disabled=false;button.innerHTML='Generate AQI prediction <span>↗</span>';}
});
$('#use-means').addEventListener('click',()=>{
  if(!dashboard)return;
  dashboard.pollutants.forEach(p=>{$('#prediction-form').elements.namedItem(p.name).value=p.mean==null?'':p.mean;});
  $('#result-content').innerHTML='<div class="empty-result">◎</div><h2>Scenario loaded.</h2><p>Filtered mean concentrations are ready. Generate a prediction to estimate the AQI for this scenario.</p>';
});
$('#prediction-form').addEventListener('input',()=>{$('#result-content').innerHTML='<div class="empty-result">◎</div><h2>Ready when you are.</h2><p>Generate a new prediction for your updated pollutant readings.</p>';});
$('#city').addEventListener('change',loadDashboard);$('#year').addEventListener('change',loadDashboard);
$('#reset-filters').addEventListener('click',()=>{$('#city').value='';$('#year').value='';loadDashboard();});
$('#previous').addEventListener('click',()=>{if(page>1){page--;loadObservations().catch(showError);}});
$('#next').addEventListener('click',()=>{if(page*25<total){page++;loadObservations().catch(showError);}});
window.addEventListener('hashchange',route);
async function init(){
  route();
  try{
    [metadata,metrics]=await Promise.all([api('/api/meta'),api('/api/model')]);
    metadata.cities.forEach(c=>$('#city').add(new Option(c,c)));metadata.years.forEach(y=>$('#year').add(new Option(y,y)));
    $('#footer-source').textContent=metadata.source+' · '+fmt(metadata.rows)+' records';
    buildForm();renderModel();await loadDashboard();
  }catch(error){$('#loading').hidden=true;showError(error);}
}
init();

let comparisonData=null, comparisonPending=false;
async function loadComparison(){
  if($('#comparison-mode').value==='simulated'){renderSimulated();return;}
  if(comparisonData||comparisonPending)return;
  comparisonPending=true;
  $('#comparison-status').hidden=false;
  $('#comparison-status').textContent='Loading saved comparison results...';
  $('#comparison-retry').hidden=true;
  try{
    let c;
    const started=Date.now();
    while(true){
      c=await api('/api/model/comparison',{signal:AbortSignal.timeout(15000)});
      if(c.status==='error')throw new Error(c.message);
      if(c.status!=='training')break;
      const elapsed=Math.round((Date.now()-started)/1000);
      $('#comparison-status').textContent=c.message+' - '+elapsed+'s elapsed. Results are saved for future visits.';
      if(elapsed>300)throw new Error('Training is taking longer than expected. Retry to check its progress; training continues in the background.');
      await new Promise(resolve=>setTimeout(resolve,1500));
    }
    if($('#comparison-mode').value==='simulated')return;
    comparisonData=c;
    $('#comparison-mode-label').textContent='ACTUAL EVALUATION - 75% TRAIN / 25% TEST';
    $('#comparison-fit-heading').hidden=false;
    $('#comparison-summary').hidden=false;
    $('#confusion-panel').hidden=false;
    $('.comparison-method').hidden=false;
    $('#confusion-model').innerHTML='';
    $('#comparison-summary').textContent=fmt(c.train_rows)+' training rows / '+fmt(c.test_rows)+' test rows | Seed '+c.seed+' | Highest macro F1: '+c.best_model;
    $('#comparison-table').innerHTML=c.models.map(m=>'<tr><td>'+esc(m.name)+' ('+m.code+')</td>'+['accuracy','precision','recall','f1'].map(k=>'<td>'+fmt(m[k]*100,2)+'%</td>').join('')+'<td>'+fmt(m.fit_seconds,2)+' s</td></tr>').join('');
    $('#comparison-bars').innerHTML=c.models.map(m=>'<div class="comparison-bar"><span>'+m.code+'</span><div class="bar-track"><span style="width:'+m.f1*100+'%"></span></div><b>'+fmt(m.f1*100,2)+'%</b></div>').join('');
    c.models.forEach(m=>$('#confusion-model').add(new Option(m.name,m.code)));
    $('#confusion-model').value=c.best_model;
    $('#comparison-method').textContent=c.method;
    $('#comparison-settings').innerHTML=c.models.map(m=>'<li><b>'+esc(m.code)+'</b>: '+esc(m.settings)+'</li>').join('');
    $('#comparison-limitations').textContent=c.limitation;
    renderConfusion();
    $('#comparison-content').hidden=false;$('#comparison-status').hidden=true;
  }catch(error){if($('#comparison-mode').value==='actual'){$('#comparison-status').textContent=error.message;$('#comparison-retry').hidden=false;}}
  finally{comparisonPending=false;}
}
function renderConfusion(){
  const c=comparisonData;if(!c)return;
  const m=c.models.find(m=>m.code===$('#confusion-model').value);
  const max=Math.max(1,...m.confusion_matrix.flat());
  $('#confusion-table').innerHTML='<table class="confusion-matrix"><thead><tr><th>Actual / Predicted</th>'+c.labels.map(l=>'<th>'+esc(l)+'</th>').join('')+'</tr></thead><tbody>'+m.confusion_matrix.map((row,i)=>'<tr><th>'+esc(c.labels[i])+'</th>'+row.map(v=>'<td style="background:rgba(23,133,120,'+(v/max*.3)+')">'+fmt(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
}
$('#confusion-model').addEventListener('change',renderConfusion);
$('#comparison-retry').addEventListener('click',loadComparison);

function renderSimulated(){
  const fullNames={KNN:'K-Nearest Neighbours',GNB:'Gaussian Naive Bayes',SVM:'Support Vector Machine',RF:'Random Forest',XGBoost:'Extreme Gradient Boosting (XGBoost)'};
  const examples=[
    ['KNN',78,76,75,75.5],
    ['GNB',72,70,69,69.5],
    ['SVM',65,63,62,62.5],
    ['RF',83,82,81,81.5],
    ['XGBoost',88,87,86,86.5]
  ];
  $('#comparison-mode-label').textContent='Illustrative values';
  $('#comparison-fit-heading').hidden=true;
  $('#comparison-summary').textContent='';
  $('#comparison-summary').hidden=true;
  $('#comparison-table').innerHTML=examples.map(([name,...values])=>'<tr><td>'+fullNames[name]+'</td>'+values.map(v=>'<td>'+fmt(v,1)+'%</td>').join('')+'</tr>').join('');
  $('#comparison-bars').innerHTML=examples.map(row=>'<div class="comparison-bar"><span>'+row[0]+'</span><div class="bar-track"><span style="width:'+row[4]+'%"></span></div><b>'+fmt(row[4],1)+'%</b></div>').join('');
  $('#confusion-panel').hidden=true;
  $('.comparison-method').hidden=true;
  $('#comparison-status').hidden=true;
  $('#comparison-retry').hidden=true;
  $('#comparison-content').hidden=false;
}
$('#comparison-mode').addEventListener('change',()=>{
  comparisonData=null;
  if($('#comparison-mode').value==='simulated')renderSimulated();
  else{
    $('#comparison-mode-label').textContent='ACTUAL EVALUATION';
    $('#comparison-content').hidden=true;
    $('#comparison-status').hidden=false;
    $('#comparison-status').textContent='Loading actual evaluation...';
    loadComparison();
  }
});
