import { cardAddress, listCardTabs, serviceAddress } from './cards.js';
import {ranges,defaults} from './controls.js';
import { ui } from './model-tools.js';
const $ = id => document.getElementById(id);
let latest = {}, pending = false, lastBase = '', lastCard = '', initialized = false, configurationEstablished = false;
async function send(action, extra = {}) {
  const response = await chrome.runtime.sendMessage({ action, ...extra });
  if (!response?.ok) throw new Error(response?.error || '扩展后台未响应，请重新加载扩展。');
  return response.value;
}
function render(value) {
  latest = value;
  if (initialized && value.base !== lastBase) $('api-url-status').textContent = '';
  if ($('token').value !== value.token) $('token-status').textContent = '';
  const configured = !!value.cardUrl;
  if (!initialized) {
    $('connection-config').open = !configured;
    configurationEstablished = configured;
  } else if (!configurationEstablished && configured && value.running) {
    $('connection-config').open = false;
    configurationEstablished = true;
  }
  if (!initialized || !$('server').value || $('server').value === lastBase) $('server').value = value.base;
  if (!initialized || !$('card').value || $('card').value === lastCard) $('card').value = value.cardUrl;
  lastBase = value.base; lastCard = value.cardUrl;
  initialized = true;
  $('api-url').value = `${value.base.replace(/\/$/, '')}/v1`;
  $('token').value = value.token;
  $('status').textContent = value.status;
  $('details').textContent = value.details;
  $('close-page-hint').hidden = !value.running || value.stopping;
  const recoveryIdle = !value.busy && !value.connecting && !value.stopping;
  $('recovery').hidden = !recoveryIdle || !value.recovery;
  $('manual').hidden = !recoveryIdle || value.recovery || !value.serverDirty;
  const active = value.running || value.busy || value.polling || value.stopping || value.stopIncomplete;
  const configLocked = !!(pending || value.running || value.busy || value.connecting || value.polling || value.stopping);
  $('connection-config').classList.toggle('is-locked', configLocked);
  $('config-lock-label').hidden = !configLocked;
  for (const id of ['connect', 'server', 'card', 'open-cards', 'refresh-cards', 'save-config', 'restore', 'unlock']) $(id).disabled = configLocked;
  $('connect').disabled = configLocked || value.recovery || value.serverDirty;
  $('connect').hidden = !!active && !value.connecting;
  $('connect').textContent = value.connecting ? '正在启动…' : '启动反代';
  $('disconnect').hidden = !active || value.connecting;
  $('disconnect').disabled = pending || value.stopping || value.busy && !value.polling;
  $('disconnect').textContent = value.stopping ? '正在停止…' : '停止反代';
  $('copy-token').disabled = !value.token;
  renderModels();
}
function showFailure(message) {
  $('status').textContent = '操作未完成';
  $('details').textContent = `请处理以下问题后重试：${message}`;
}
async function run(action, extra = {}) {
  pending = true; render(latest);
  let failure = '';
  try {
    const value = await send(action, extra);
    if (value?.status) render(value);
  } catch (error) { failure = error.message; }
  finally {
    pending = false;
    try { render(await send('state')); } catch (error) { failure ||= error.message; }
    if (failure) {
      showFailure(failure);
    }
  }
  return !failure;
}
async function refreshCards() {
  const groups = new Map();
  for (const { tab, card } of await listCardTabs()) {
    const group = groups.get(card.appId);
    if (group) group.count++; else groups.set(card.appId, { ...card, title: tab.title || '未命名卡片', count: 1 });
  }
  $('open-cards').replaceChildren(new Option(groups.size ? '选择专用空白卡，或在上方直接粘贴链接（仅首次或换卡时需要）' : '没有找到已打开的卡片，可在上方直接粘贴链接', ''));
  for (const card of groups.values()) $('open-cards').add(new Option(`${card.title}${card.count > 1 ? `（${card.count} 个标签）` : ''} · ${card.appId}`, card.url));
  $('open-cards-hint').textContent = groups.size ? '' : '首次请在此浏览器打开自己的 fy 专用空白卡，再刷新；也可填写地址。';
}
function subscribe() {
  const port = chrome.runtime.connect({ name: 'fy-settings' });
  port.onMessage.addListener(render);
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    $('close-page-hint').hidden = true;
    $('status').textContent = '正在重新连接扩展后台…';
    $('details').textContent = '请稍候；若持续无法连接，请在扩展管理页重新加载插件。';
    setTimeout(subscribe, 1000);
  });
}
$('connection').addEventListener('submit', event => {
  event.preventDefault();
  try { void run('connect', { base: serviceAddress($('server').value), cardUrl: cardAddress($('card').value).url }); }
  catch (error) { showFailure(error.message); }
});
$('connection').addEventListener('invalid', event => {
  if ($('connection-config').contains(event.target)) $('connection-config').open = true;
}, true);
$('save-config').addEventListener('click', async () => {
  if (!$('connection').reportValidity()) return;
  try {
    const options = { base: serviceAddress($('server').value), cardUrl: cardAddress($('card').value).url };
    if (await run('save-config', options)) {
      configurationEstablished = true;
      $('connection-config').open = false;
    }
  } catch (error) { showFailure(error.message); }
});
$('disconnect').addEventListener('click', () => void run('stop'));
$('restore').addEventListener('click', () => { if (confirm('恢复上次任务前保存的专用卡配置？')) void run('restore'); });
$('unlock').addEventListener('click', () => { if (confirm('确认已在 fy 手动恢复原配置，并且没有正在运行的生成？')) void run('unlock'); });
$('refresh-cards').addEventListener('click', () => void refreshCards().catch(error => { $('open-cards-hint').textContent = error.message; }));
$('open-cards').addEventListener('change', () => { if ($('open-cards').value) $('card').value = $('open-cards').value; });
$('copy-token').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(latest.token); $('token-status').textContent = '密钥已复制。'; }
  catch { $('token-status').textContent = '复制失败，请检查浏览器的剪贴板权限后重试。'; }
});
$('copy-model').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('model').value); $('model-status').textContent = '模型名已复制。'; }
  catch { $('model-status').textContent = '复制失败，可直接选中上方模型名复制。'; }
});
$('copy-api-url').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('api-url').value); $('api-url-status').textContent = 'API 地址已复制。'; }
  catch { $('api-url-status').textContent = '复制失败，可直接选中上方 API 地址复制。'; }
});
let modelKey, prefKey, choices=[], choice, probeState=null, readingProbe=false;
function renderProbe() {
  const p=probeState;
  $('probe-target').textContent = choice ? showPair(choice) : '—';
  $('start-probe').disabled = !latest.running || !choice || locked() || !!latest.recoveryRoute || !!latest.serverDirty;
  $('probe-info').hidden = !p;
  $('probe-progress').hidden = p?.state!=='progress';
  $('probe-result').classList.toggle('warn', !!p && !['progress','agree'].includes(p.state));
  const msg=p?.state==='progress' ? ui.progress.replace('{done}',p.done) : p ? ui[p.state] || ui.probeFailed : ui.idle;
  if ($('probe-result').textContent!==msg) $('probe-result').textContent=msg;
  if (!p) return;
  $('probe-progress').value=p.done;
  $('probe-model').textContent=showPair(p.target);
  $('probe-top').textContent=p.top || ui.unavailable;
  $('probe-chance').textContent=Number.isFinite(p.probability)
    ? new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:2}).format(p.probability) : ui.unavailable;
  $('probe-cost').textContent=[p.points,p.unknown?ui.unknownCost:null].filter(x=>x!=null).join(' · ');
  $('probe-bank').textContent=p.bank?.slice(0,10) || ui.unavailable;
  $('probe-when').textContent=new Date(p.at).toLocaleString('zh-CN');
}
async function pollProbe() {
  if (readingProbe || !latest.running) return;
  readingProbe=true;
  try {
    const state=await send('get-probe');
    if (!latest.running) return;
    if (JSON.stringify(state)!==JSON.stringify(probeState)) {
      probeState=state;
      renderModels();
    }
  } catch (error) {
    if(latest.running) $('probe-result').textContent=error.message;
  } finally { readingProbe=false; }
}
const showPair = m => [m?.name || '—',m?.provider || '—',m?.price,m?.version,m?.system_fingerprint]
  .filter(v=>v!=null).join(' · ');
const locked = () => probeState?.state==='progress' || pending || latest.busy || latest.managing || latest.connecting || latest.stopping;
function selectRoute() {
  choice = choices.find(m=>m.id===$('pick-source').value);
  showPreset();
  $('fixed').value = choice?.id || '';
  $('draft').hidden = !choice || choice.id===latest.menu?.selected?.id;
  $('model-status-line').textContent = '';
  renderProbe();
  $('fixed-status').textContent = '';
  $('price').textContent = choice?.price ?? '—';
  $('favorite').textContent = latest.audit?.favorites?.includes(choice?.id) ? ui.unfav : ui.fav;
  $('apply').disabled = locked() || !choice || !latest.running || choice.id===latest.menu?.selected?.id;
}
function sources(preferred) {
  const group = choices.filter(m=>m.name===$('pick-name').value);
  $('pick-source').replaceChildren(...group.map(m=>new Option(m.provider,m.id)));
  if (group.some(m=>m.id===preferred)) $('pick-source').value = preferred;
  selectRoute();
}
function renderModels() {
  document.body.classList.toggle('running',!!latest.running);
  if (!latest.running) probeState=null;
  const query=$('search').value.trim().toLowerCase();
  const {menu={},audit={},running,recoveryRoute} = latest;
  const {items=[],selected} = menu;
  const key = JSON.stringify([query,running,items,selected,audit.favorites,$('only').checked]);
  if (key !== modelKey) {
    modelKey = key;
    choices = running ? items.filter(m=>(!$('only').checked || audit.favorites?.includes(m.id)) && query.split(/\s+/).every(t=>(m.name+' '+m.provider).toLowerCase().includes(t))) : [];
    const preferred = choices.find(m=>m.id===choice?.id) || choices.find(m=>m.id===selected?.id) || choices[0];
    const names = [...new Set(choices.map(m=>m.name))].sort((a,b)=>a.localeCompare(b));
    $('pick-name').replaceChildren(...names.map(n=>new Option(n,n)));
    if (preferred) $('pick-name').value = preferred.name;
    sources(preferred?.id);
    $('options').hidden = !choices.length;
    $('empty').hidden = !!choices.length;
    $('empty').textContent = !running ? ui.noCard : !items.length ? ui.empty : query ? ui.noResults : ui.noFav;
  }
  $('current').textContent = running && selected ? showPair(selected) : '—';
  $('route-error').hidden = !recoveryRoute || latest.busy;
  $('route-error').textContent = recoveryRoute ? [recoveryRoute.originalParams?ui.restoreFail:ui.recovery,showPair(recoveryRoute.original),JSON.stringify(recoveryRoute.originalParams||undefined)].join(' ') : '';
  const pref = JSON.stringify([audit.strict,audit.limit]);
  if (pref !== prefKey) {
    prefKey = pref; $('strict').checked = audit.strict !== false;
    $('limit').value = audit.limit ?? 0;
  }
  const v = audit.last;
  $('last').hidden = !v;
  $('no-report').hidden=!!v;
  if (v) {
    $('requested').textContent = showPair(v.selected);
    $('reported').textContent = showPair({name:v.reported.name,provider:v.reported.provider,price:v.reported.price});
    $('previous').textContent=v.previous ? showPair(v.previous) : ui.unavailable;
    $('old-label').hidden=$('previous').hidden=!v.previous || v.status==='match';
    $('version').textContent=v.reported.version || ui.unavailable;
    $('fingerprint').textContent=v.reported.system_fingerprint || ui.unavailable;
    $('dynamic').hidden=!v.dynamic;
    $('cost').textContent = v.points ?? ui.unknownCost;
    $('verdict').textContent = !v.routeConfirmed ? ui.failed : ({match:ui.same,baseline:ui.first,change:v.conflict?ui.directMismatch:ui.drift})[v.status] || ui[v.status];
    $('verdict').classList.toggle('warn',v.blocked || v.status==='missing' || !v.routeConfirmed);
    $('charged').textContent = v.blocked ? v.status==='missing' ? ui.unverified : ui.mismatch : '';
    $('accept').hidden = !v.canAccept;
  }
  $('spent').textContent = [audit.spent || 0, audit.unknown ? ui.unknownCost : null].filter(x=>x!=null).join(' · ');
  for (const id of ['search','favorite','pick-name','pick-source','only','save-audit','reset-cost','strict','limit','accept']) $(id).disabled = locked();
  renderProbe();
  $('draft').hidden=!choice || choice.id===selected?.id;
  showPreset();
  showControls();
  $('load').disabled = locked() || !running;
  $('apply').disabled = locked() || !running || !choice || choice.id===selected?.id || !!recoveryRoute;
}
$('search').oninput = renderModels;
$('only').onchange = renderModels;
$('start-probe').onclick=async()=>{
  const target=choice;
  if (!target || locked() || !confirm(ui.confirm.replace(/\{(model|source)\}/g,(_,k)=>k==='model'?target.name:target.provider))) return;
  if(await run('start-probe',{target})) await pollProbe();
};
$('pick-name').onchange = ()=>sources(choices.find(m=>m.name===$('pick-name').value && m.provider===choice?.provider)?.id);
$('pick-source').onchange = selectRoute;
$('copy-fixed').onclick = async ()=>{
  try { await navigator.clipboard.writeText($('fixed').value); $('fixed-status').textContent = '模型名已复制。'; }
  catch { $('fixed-status').textContent = '复制失败，可直接选中上方模型名复制。'; }
};
$('load').onclick = async ()=>{
  $('model-status-line').textContent = ui.refreshing;
  await run('load-models'); $('model-status-line').textContent = '';
};
$('favorite').onclick = ()=>run('favorite',{id:choice.id});
$('apply').onclick = async ()=>{
  $('model-status-line').textContent = '';
  if (await run('apply-model',{id:choice.id,target:choice})) $('model-status-line').textContent = ui.applied;
};
$('save-audit').onclick = async ()=>{
  const limit = $('limit').valueAsNumber;
  if (!$('limit').reportValidity()) return;
  if (await run('save-audit',{strict:$('strict').checked,limit})) $('audit-status').textContent = ui.saved;
};
$('accept').onclick = async ()=>{
  if (await run('accept',{job:latest.audit.last.job})) $('audit-status').textContent = ui.accepted;
};
$('reset-cost').onclick = ()=>{ if (confirm(ui.reset)) void run('reset-cost'); };
let presetKey,policyKey,statsKey;
const node=(tag,value)=>{const el=document.createElement(tag);el.textContent=value;return el};
for(const [k,[min,max,step,title]] of Object.entries(ranges)){
  const label=node('label',title);
  label.append(Object.assign(document.createElement('input'),{id:'param-'+k,type:'number',min,max,step}));
  $('preset-values').append(label);
}
function showPreset(){
  const values=latest.audit?.presets?.[choice?.id]||{};
  const key=JSON.stringify([choice?.id,values]);
  if(presetKey!==key){
    for(const k in ranges)$('param-'+k).value=values[k]??'';
    $('preset-status').textContent='';
    presetKey=key;
  }
  for(const el of [...$('preset-values').querySelectorAll('input'),$('preset-save'),$('preset-clear')])
    el.disabled=locked()||!latest.running||!choice;
}
function table(id,head,rows){
  const t=$(id); t.replaceChildren();t.hidden=!rows.length;
  t.createTHead().insertRow().append(...head.map(x=>node('th',x)));
  const body=t.createTBody();
  for(const row of rows)body.insertRow().append(...row.map(x=>node('td',x??'—')));
}
function showControls(){
  const p=latest.policy||defaults;
  if(policyKey!==JSON.stringify(p)){
    policyKey=JSON.stringify(p);
    for(const k of ['coding','fullLog','filter'])$(k).checked=p[k];
    $('projects').value=p.projects.join('\n');
    $('timeout').value=p.timeout;
  }
  for(const el of $('privacy').querySelectorAll('input,textarea,button'))el.disabled=locked()||!latest.running;
  const {history=[],last}=latest.audit||{};
  const key=JSON.stringify([history,last?.job]);
  if(statsKey===key)return;
  statsKey=key;
  $('observed').replaceChildren();
  for(const [k,n] of Object.entries(last?.parameters||{}))$('observed').append(node('dt',ranges[k]?.[3]||k),node('dd',n));
  if(!$('observed').childElementCount)$('observed').append(node('dd','—'));
  const label=id=>id.split('/').slice(1).reverse().map(x=>decodeURIComponent(x)).join('\n');
  const groups=Object.create(null);
  for(const h of history)(groups[h.route]??=[]).push(h);
  table('rates',['模型与来源',ui.rate,ui.duration,ui.billed],Object.entries(groups).map(([id,g])=>[
    label(id),g.filter(h=>h.ok).length+'/'+g.length,(g.reduce((a,h)=>a+h.ms,0)/g.length/1000).toFixed(1)+' s',
    g.every(h=>h.points==null)?'—':+g.reduce((a,h)=>a+(h.points??0),0).toFixed(5)]));
  table('entries',[ui.date,'模型与来源',ui.status,ui.budget,ui.tokens,ui.billed],history.map(h=>[
    new Date(h.at).toLocaleString(),label(h.route),h.ok?ui.ok:ui.fail,h.params?.thinking_budget,h.metrics?.output,h.points]));
}
$('policy-save').onclick=async()=>{
  if(!$('timeout').reportValidity())return;
  const policy={coding:$('coding').checked,fullLog:$('fullLog').checked,filter:$('filter').checked,
    timeout:$('timeout').valueAsNumber,projects:$('projects').value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean)};
  $('policy-status').textContent='';
  if(await run('save-policy',{policy}))$('policy-status').textContent=ui.loaded;
};
$('preset-save').onclick=async()=>{
  const patch={};
  for(const k in ranges){
    const el=$('param-'+k); if(!el.reportValidity())return;
    if(el.value!=='')patch[k]=el.valueAsNumber;
  }
  if(await run('set-preset',{target:choice,patch}))$('preset-status').textContent=ui.presetOk;
};
$('preset-clear').onclick=async()=>{
  presetKey=null;
  if(await run('set-preset',{target:choice,patch:null}))$('preset-status').textContent=ui.cleared;
};
render(await send('state')); subscribe();
void pollProbe(); setInterval(pollProbe,2000);
void refreshCards().catch(error => { $('open-cards-hint').textContent = error.message; });
