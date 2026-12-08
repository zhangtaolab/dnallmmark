import DataAPI from './js/data.js';

const $ = id => document.getElementById(id);
const txt = value => document.createTextNode(String(value));
const cache = new Map();
const labels = {rank_score:'Rank Score',z_score:'Z-score',mcc:'MCC',auprc:'AUPRC',r2:'R²',
  f1:'F1',accuracy:'Accuracy',loss:'Loss',auroc:'AUROC',mse:'MSE',pearson_r:'Pearson r',
  spearman_r:'Spearman ρ',precision:'Precision',recall:'Recall'};
const modes = {full:'Full',lora:'LoRA',probe:'Probe'};
const scopes = {'':'All',animal:'Animal',plant:'Plant',microbe:'Microbe',multiple:'Multiple'};
const ref = 'supervised-baseline';
const finite = Number.isFinite;
const f = (n,k=3) => finite(n) ? n.toFixed(k) : '—';
const print = row => finite(row.mean) ? f(row.mean)+' ± '+f(row.sd) : '—';
const seedLabel = row => row.seeds.length+'/3'+(row.seeds.length ? ' ('+row.seeds.join(', ')+')' : '');
let mode='full', chart, pending=0;
let colors = new Map();
function color(id) { return id===ref ? '#a64d23' : colors.get(id) || '#248388'; }
async function load(key) {
  if (!cache.has(key)) {
    const p=(async()=>{
      if (window.DNALLM_DATA) return (await window.DNALLM_DATA)[key];
      const res=await fetch('./data/multiseed/'+key);
      if (!res.ok) throw Error('Cannot load '+key+' ('+res.status+')');
      return res.json();
    })();
    cache.set(key,p);
    p.catch(()=>cache.delete(key));
  }
  return cache.get(key);
}
function select(id,entries,defaultKey) {
  const old=$(id).value;
  $(id).replaceChildren(...entries.map(([k,v])=>new Option(v,k)));
  $(id).value=entries.some(([k])=>k===old)?old:defaultKey;
}
function cellStats(entry,key) {
  const s=entry.statistics[key];
  return {mean:s.mean,sd:s.sd,seeds:s.valid_seeds};
}
function cellCost(entry) {
  const value=entry.performance.FLOPs;
  return {cost:finite(value)?value/1e15:null};
}
function boardRows(obj,key) {
  return Object.entries(obj).map(([id,{model,performance:p}])=>{
    return {id,label:model.name,size:model['size (M)'],mean:p[key],sd:p[key+'_sd'],seeds:p.valid_seeds,
      rank:key==='rank_score'?p.rank:p.z_rank,cost:p.avg_PFLOPs,tasks:p.samples+'/'+p.target};
  });
}
function rawRow(id,label,entry,key,task) {
  return {id,label,size:entry.model?.['size (M)'],...cellStats(entry,key),...cellCost(entry),task,
    detail:entry.test_count_match==='different count'?'Test counts differ':'',rank:null};
}
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
function rankCell(rank){
  if(!finite(rank))return txt('—');
  const r=Number.isInteger(rank)?rank:Math.round(rank*10)/10;
  return el('span','rank-badge rank-'+(r<=3?r:'default'),String(r));
}
function modelCell(row){
  const wrap=el('div','model-info');
  const av=el('div','model-icon',(row.label||'?').charAt(0).toUpperCase());
  const c=color(row.id);
  av.style.backgroundColor=c+'20';
  av.style.color=c;
  wrap.append(av,el('span','model-name',row.label+(row.detail?' †':'')));
  return wrap;
}
function scoreCell(row){
  if(!finite(row.mean))return txt('—');
  const wrap=el('span','v3-interval');
  wrap.append(el('span','v3-interval-value',f(row.mean)));
  if(finite(row.sd))wrap.append(el('span','v3-sd','± '+f(row.sd)));
  return wrap;
}
function seedCell(row){
  const n=row.seeds.length;
  const badge=el('span','v3-seed-badge v3-seed-badge-'+(n===3?'full':n===0?'none':'partial'),n+'/3');
  badge.title=n?row.seeds.join(', '):'no valid seeds';
  return badge;
}
function sortRows(rows) {
  const order=$('sort').value;
  return rows.sort((a,b)=>{
    if (order==='name') return a.label.localeCompare(b.label);
    if (!finite(a.mean)||!finite(b.mean)) return Number(!finite(a.mean))-Number(!finite(b.mean));
    return (order==='asc'?1:-1)*(a.mean-b.mean)||a.label.localeCompare(b.label);
  });
}
function addTable(rows,view) {
  const withRank=view==='leaderboard';
  const withSize=['leaderboard','task'].includes(view);
  const withTasks=view==='paired';
  const withCost=view!=='paired';
  const cols=[...(withRank?['Rank']:[]),view==='model'?'Task':'Model',...(withSize?['Size (M)']:[]),
    'Mean ± SD','Valid seeds',...(withTasks?['Tasks']:[]),...(withCost?['Mean PFLOP / task']:[])];
  const header=document.createElement('tr');
  cols.forEach(c=>{const th=document.createElement('th');th.textContent=c;header.append(th);});
  $('columns').replaceChildren(header);
  $('rows').replaceChildren(...rows.map(row=>{
    const tr=document.createElement('tr');
    if(row.id===ref)tr.className='ref';
    const cells=[];
    if(withRank)cells.push(rankCell(row.rank));
    cells.push(modelCell(row));
    if(withSize)cells.push(txt(row.size??'—'));
    cells.push(scoreCell(row),seedCell(row));
    if(withTasks)cells.push(txt(row.tasks));
    if(withCost)cells.push(txt(f(row.cost,4)));
    for(const c of cells){const td=document.createElement('td');td.append(c);tr.append(td);}
    return tr;
  }));
}
// Chart.js controller for vertical (scatter) and horizontal (bar) sample SD whiskers.
const whiskers={id:'seedWhiskers',afterDatasetsDraw(c){
  const {ctx,chartArea:a}=c;
  ctx.save();ctx.beginPath();ctx.rect(a.left,a.top,a.width,a.height);ctx.clip();
  ctx.lineWidth=1.3;ctx.strokeStyle='#373f4b';
  c.data.datasets.forEach((set,i)=>{
    if(!c.isDatasetVisible(i))return;
    c.getDatasetMeta(i).data.forEach((el,j)=>{
      const row=set.rows[j];if(!finite(row.sd)||!finite(row.mean))return;
      const horizontal=c.config.type==='bar';
      const scale=horizontal?c.scales.x:c.scales.y;
      const l=scale.getPixelForValue(row.mean-row.sd),h=scale.getPixelForValue(row.mean+row.sd);
      const {x,y}=el;
      ctx.beginPath();
      if(horizontal){ctx.moveTo(l,y);ctx.lineTo(h,y);[l,h].forEach(v=>{ctx.moveTo(v,y-3);ctx.lineTo(v,y+3);});}
      else {ctx.moveTo(x,l);ctx.lineTo(x,h);[l,h].forEach(v=>{ctx.moveTo(x-3,v);ctx.lineTo(x+3,v);});}
      ctx.stroke();
    });
  });ctx.restore();
}};
function draw(rows,view,key) {
  chart?.destroy();
  const scatter=view==='leaderboard';
  const data=rows.filter(r=>finite(r.mean)&&(!scatter||r.cost>0));
  const shade=r=>color(view==='model'?$('model').value:r.id);
  $('canvasBox').style.height=scatter?'460px':Math.max(260,23*data.length+70)+'px';
  $('legend').hidden=!scatter;
  $('legend').replaceChildren(...data.map(r=>{
    const li=document.createElement('div');li.className='legend-item';
    const dot=document.createElement('span');dot.className='legend-color';dot.style.background=shade(r);
    if(r.id===ref)dot.style.transform='rotate(45deg)';
    li.append(dot,txt(r.label));return li;
  }));
  const intervals=data.flatMap(r=>[r.mean-(r.sd??0),r.mean+(r.sd??0)]);
  const low=intervals.length?Math.min(...intervals):0, high=intervals.length?Math.max(...intervals):1;
  const span=Math.max(high-low,.01);
  const metricAxis={title:{display:true,text:labels[key]},suggestedMin:low-span*.05,suggestedMax:high+span*.05};
  const ds=scatter?data.map(r=>({label:r.label,data:[{x:r.cost,y:r.mean}],rows:[r],pointStyle:r.id===ref?'rectRot':'circle',
    backgroundColor:shade(r)+'aa',borderColor:shade(r),pointRadius:r.id===ref?7:5})):
    [{label:labels[key],rows:data,data:data.map(r=>r.mean),backgroundColor:data.map(r=>shade(r)+'aa'),borderWidth:1,borderColor:data.map(shade)}];
  const options={responsive:true,maintainAspectRatio:false,animation:false,plugins:{legend:{display:false},
    tooltip:{callbacks:{label:ctx=>{const r=ctx.dataset.rows[ctx.dataIndex];return [r.label,labels[key]+': '+print(r),
      'Valid seeds: '+seedLabel(r),...(view==='paired'?['Matched tasks: '+r.tasks]:['PFLOP: '+f(r.cost,4)])];}}}},
    scales:scatter?{x:{type:$('scale').value,title:{display:true,text:'Mean training cost per task (PFLOP)'}},y:metricAxis}:
      {x:{...metricAxis,beginAtZero:true},y:{ticks:{autoSkip:false}}}};
  if(!scatter)options.indexAxis='y';
  chart=new Chart($('plot'),{type:scatter?'scatter':'bar',data:{labels:scatter?undefined:data.map(r=>r.label),datasets:ds},options,plugins:[whiskers]});
  return data.length;
}
async function render(resetMetric=false){
  const seq=++pending;
  const valid=()=>seq===pending;
  const view=['task','model','paired'].includes(location.hash.slice(1))?location.hash.slice(1):'leaderboard';
  document.querySelectorAll('.nav-link').forEach(a=>a.classList.toggle('active',a.hash==='#'+view));
  $('scopeBox').hidden=$('scaleBox').hidden=view!=='leaderboard';
  $('taskBox').hidden=view!=='task';$('modelBox').hidden=view!=='model';
  $('title').textContent={leaderboard:'Leaderboards',task:'Task Benchmark',model:'Fine-tuning Results',paired:'Matched strategies'}[view];
  const url=mode+'/';
  const all=await load(url+'models_comparison.json');
  const completeIds=Object.keys(await load('full/models_comparison.json')).sort();
  if(!valid())return;
  colors=new Map(completeIds.filter(k=>k!==ref).map((id,i)=>[id,DataAPI.getColorForModel(id,i)]));
  const scoreOpts=['rank_score','z_score'];let rows,key,sub='';
  if(view==='leaderboard'){
    if(resetMetric)$('metric').replaceChildren();
    select('metric',scoreOpts.map(k=>[k,labels[k]]),'rank_score');key=$('metric').value;
    const scope=$('scope').value;
    const obj=scope?await load(url+'models_comparison_'+scope+'.json'):all;
    if(!valid())return;
    rows=boardRows(obj,key);
    sub=scopes[scope]+' · '+modes[mode];
  }else if(view==='paired'){
    const data=await load('matched_strategies.json');if(!valid())return;
    select('metric',[['rank_score','Rank Score']],'rank_score');key='rank_score';
    rows=Object.entries(data).map(([id,d])=>{
      const stats=d.strategies[mode];
      return {id,label:d.name,mean:stats.mean,sd:stats.sd,seeds:stats.valid_seeds,tasks:d.shared_tasks};
    });
    sub='Paired tasks · '+modes[mode];
  }else if(view==='task'){
    const index=await load(url+'tasks.json');if(!valid())return;
    select('task',index.tasks.map(t=>[t.id,t.displayName]),index.tasks[0].id);
    const t=index.tasks.find(t=>t.id===$('task').value);
    const doc=await load(url+'task_performance/'+t.fileName);if(!valid())return;
    const available=Object.keys(labels).filter(k=>Object.values(doc.performance).some(e=>e.statistics[k]?.n_seeds>0));
    if(resetMetric)$('metric').replaceChildren();
    select('metric',[...new Set([t.metric,...scoreOpts,...available])].map(k=>[k,labels[k]]),t.metric);key=$('metric').value;
    rows=Object.entries(doc.performance).map(([id,e])=>rawRow(id,e.model.name,e,key,t.id));
    sub=t.displayName+' · '+modes[mode];
  }else{
    const ids=Object.keys(all);
    select('model',ids.map(k=>[k,all[k].model.name]),ids[0]);
    const id=$('model').value;
    const doc=await load(url+'model_performance/'+encodeURIComponent(id)+'_performance.json');if(!valid())return;
    if(resetMetric)$('metric').replaceChildren();
    select('metric',[...scoreOpts,'mcc','auprc','r2'].map(k=>[k,labels[k]]),'rank_score');key=$('metric').value;
    rows=Object.entries(doc.performance).filter(([,e])=>scoreOpts.includes(key)||e.dataset.metric===key)
      .map(([task,e])=>rawRow(id,task.replaceAll('_',' '),e,key,task));
    sub=doc.info.name+' · '+modes[mode];
  }
  sortRows(rows);addTable(rows,view);
  const num=draw(rows,view,key);
  $('chartTitle').textContent=(view==='leaderboard'?'Training cost vs. ':'')+labels[key]+' · '+sub;
  $('note').textContent='Error bars show sample SD across valid seeds. '+(mode==='full'&&view!=='paired'?'The supervised baseline is an external reference.':'');
  $('tableTitle').textContent=view==='model'?'Task Performance':'Model Performance';
  const mismatch=mode==='full'&&(view==='leaderboard'||rows.some(r=>r.detail));
  $('reason').textContent=(num<rows.length?(rows.length-num)+' table entries lack a plottable score or cost. ':'')+
    (view==='paired'?'30 models with at least 32 shared tasks. Ranks use the same competitors under all three strategies (Figure S3). ':'')+
    (view==='leaderboard'?'Ranks are fixed within each strategy and task origin. ':'')+
    (mismatch?(view==='leaderboard'?'14 of 47 tasks have different reported baseline and pretrained test counts.':'† Reported baseline and pretrained test counts differ.'):'');
}
function update(reset=false){render(reset).catch(e=>{console.error(e);$('reason').textContent=e.message;});}
for(const [k,v] of Object.entries(modes)){
  const b=document.createElement('button');b.className='tag'+(k===mode?' active':'');b.textContent=v;b.dataset.mode=k;
  b.onclick=()=>{mode=k;for(const x of $('strategies').children)x.classList.toggle('active',x===b);update(true);};$('strategies').append(b);
}
select('scope',Object.entries(scopes),'');
for(const key of ['scope','task','model','metric','scale','sort'])$(key).onchange=()=>update(key==='task');
window.addEventListener('hashchange',()=>update(true));
update(true);
