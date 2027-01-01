import { fyPage } from './page-adapter.js';
import { cardAddress, listCardTabs, serviceAddress } from './cards.js';
import { fyTrafficRelay } from './traffic-relay.js';

import { pickRoute } from './model-picker.js';
import { ui, assess, same, checkBudget, fixedModels } from './model-tools.js';

import {fyParameters} from './parameters.js';
import {defaults, policyOf, sameParams, pickNumbers, validateOutput} from './controls.js';
let policy=defaults;
async function panel(appId,route,patch={},expected=null,strict=true){
  if(await findTab(appId)!==currentTab)throw Error(ui.noCard);
  const [frame]=await chrome.scripting.executeScript({target:{tabId:currentTab},world:'ISOLATED',
    func:fyParameters,args:[appId,route,patch,expected,strict]});
  const value=frame?.result;
  if(!value?.data)throw Error((Object.hasOwn(ui,value?.error)?ui[value.error]:ui.panelFail)+' FY_PARAM_'+(value?.stage||'FRAME'));
  return value.data;
}
let menu = { items:[], selected:null }, managing = false;
const getAudit = async () => (await chrome.storage.local.get('audit')).audit || {};
async function pick(appId, target=null, expected=null) {
  if (await findTab(appId) !== currentTab) throw Error(ui.noCard);
  const [frame] = await chrome.scripting.executeScript({
    target:{tabId:currentTab}, world:'ISOLATED', func:pickRoute, args:[appId,target,expected]
  });
  const view = frame?.result;
  if (!view?.selected || !view?.items?.length) throw Error([Object.hasOwn(ui,view?.error) ? ui[view.error] : ui.noMenu, 'FY_MENU_' + (view?.stage || 'FRAME')].join(' '));
  menu = { selected:view.selected, items:fixedModels(view.items) };
  return menu;
}
async function verifyRecovery(appId, view) {
  const { routeRecovery:r } = await chrome.storage.local.get('routeRecovery');
  if (!r) return;
  if (appId !== r.appId || !same(view.selected,r.original)) throw Error(ui.recovery);
  if(r.originalParams&&!sameParams(await panel(appId,r.original),r.originalParams))throw Error(ui.restoreFail);
  await chrome.storage.local.remove('routeRecovery');
}
async function manage(msg) {
  if (busy || connecting || stopping || managing) throw Error(ui.busy);
  managing = true;
  try {
    const audit = await getAudit();
    if (running && (await request('/bridge/status')).probing) throw Error(ui.probeBusy);
    switch (msg.action) {
      case 'save-policy': {
        if(!running)throw Error(ui.noCard);
        const next=policyOf(msg.policy);
        try{
          await request('/bridge/policy',next);
          await chrome.storage.local.set({policy:next});
          policy=next;
        }catch(err){
          running=false;pollController?.abort();
          throw err;
        }
        return;
      }
      case 'set-preset': {
        if(!running||!menu.items.some(m=>same(m,msg.target)))throw Error(ui.stale);
        const presets=audit.presets||={};
        if(msg.patch===null)delete presets[msg.target.id];
        else presets[msg.target.id]=pickNumbers(msg.patch);
        break;
      }
      case 'start-probe': {
        const target = menu.items.find(m=>m.id===msg.target?.id);
        if (!running || !same(target,msg.target) || serverDirty || (await chrome.storage.local.get('routeRecovery')).routeRecovery)
          throw Error(ui.stale);
        checkBudget(audit);
        await request('/bridge/probe',{target});
        return;
      }
      case 'save-audit':
        if (!Number.isSafeInteger(msg.limit) || msg.limit<0) throw Error(ui.invalidBudget);
        audit.limit = msg.limit; audit.strict = !!msg.strict;
        break;
      case 'reset-cost':
        audit.spent = 0; audit.unknown = false; audit.pendingFee = false;
        break;
      case 'accept':
        if (!audit.last?.canAccept || audit.last.job !== msg.job) throw Error(ui.stale);
        audit.baselines[audit.last.selected.id] = audit.last.reported;
        audit.last.canAccept = false;
        break;
      case 'favorite': {
        if (!menu.items.some(item=>item.id===msg.id)) throw Error(ui.stale);
        const pairs = new Set(audit.favorites);
        if (!pairs.delete(msg.id)) pairs.add(msg.id);
        audit.favorites = [...pairs];
        break;
      }
      default: {
        if (!running || !connection?.appId || serverDirty) throw Error(ui.noCard);
        const {appId} = connection;
        const status = await request('/bridge/status');
        if (status.dirty || status.active || status.queued || !status.workerConnected) throw Error(ui.busy);
        const target = menu.items.find(m=>m.id===msg.id);
        const old = menu.selected;
        const view = await pick(appId);
        await verifyRecovery(appId,view);
        if (msg.action === 'apply-model') {
          if (!same(view.selected,old) || !target || !same(target,msg.target)) throw Error(ui.stale);
          await pick(appId,target,old);
        }
        await request('/bridge/models',{appId, models:menu.items});
        return;
      }
    }
    await chrome.storage.local.set({audit});
  } finally { managing = false; await publish(); }
}
async function beginRoute(job) {
  const audit = await getAudit();
  checkBudget(audit);
  const view = await pick(job.appId);
  await verifyRecovery(job.appId,view);
  const original = view.selected;
  const target = job.target || original;
  if (job.target && !view.items.some(m=>same(m,target))) throw Error(ui.stale);
  if (cancelRequested || !running || Date.now()>=job.deadline) throw Error(ui.busy);
  const restore = !same(original,target);
  const patch={...(!job.internal&&audit.presets?.[target.id]),...job.generation};
  const inspect=restore||!!Object.keys(patch).length||job.coding;
  const originalParams=inspect?await panel(job.appId,original):null;
  if(inspect)await chrome.storage.local.set({routeRecovery:{appId:job.appId,original,target,originalParams}});
  return {original,target,restore,audit,patch,originalParams,started:Date.now()};
}
async function applyParameters(job,ctx){
  if(!ctx.originalParams)return {};
  ctx.before=ctx.restore?await panel(job.appId,ctx.target):ctx.originalParams;
  if(job.coding&&(!ctx.before.context||job.inputBytes+256>(ctx.patch.context??ctx.before.context)))throw Error(ui.long);
  ctx.applied=Object.keys(ctx.patch).length?
    await panel(job.appId,ctx.target,ctx.patch,ctx.before,job.coding):ctx.before;
  return Object.fromEntries(['temperature','top_p','max_tokens'].filter(k=>k in ctx.patch).map(k=>[k,ctx.applied[k]]));
}
async function endRoute(job, context, result, interrupted) {
  const {target,original,restore,audit} = context;
  let failure;
  try {
    const after = await pick(job.appId);
    if (restore && same(after.selected,original)) {
      await verifyRecovery(job.appId,after);
      if (result.attempted || result.text) failure = ui.failed;
    } else {
      if (!same(after.selected,target)) throw Error(ui.failed);
      if(context.originalParams){
        const expected=context.applied||context.before;
        if(!expected)throw Error(ui.restoreFail);
        if(restore){
          await panel(job.appId,target,{},expected);
          await pick(job.appId,original,target);
          await panel(job.appId,original,context.originalParams);
        }else await panel(job.appId,original,context.originalParams,expected);
        await verifyRecovery(job.appId,menu);
      }
    }
  } catch (err) {
    failure = [context.originalParams ? ui.restoreFail : ui.failed,err.message.match(/FY_(?:MENU|PARAM)_\w+/)?.[0]].filter(Boolean).join(' ');
  }
  if (interrupted || result.attempted || result.text) {
    if(!result.error&&result.text){
      if(Object.entries(context.legacy||{}).some(([k,n])=>n!==result.generationApplied?.[k]))result.error=ui.changed;
      else result.generationApplied=Object.fromEntries(Object.keys(job.generation).map(k=>[k,context.applied[k]]));
      try{
        if(job.contract&&result.finishReason!=='stop')throw Error(ui.format);
        validateOutput(result.text,job.contract);
      }catch{result.error=ui.format}
    }
    const bases = audit.baselines ||= {};
    const v = assess(target,result.evidence,bases[target.id],audit.strict !== false);
    v.job = job.id;
    v.routeConfirmed = !failure;
    v.parameters=context.applied||null;
    v.requested=context.patch;
    v.metrics=result.metrics||{};
    v.elapsed_ms=Date.now()-context.started;
    v.restored=!failure&&!!result.restored;
    if (failure || result.error) v.canAccept = false;
    if (!failure && !result.error && result.text && !v.blocked && v.status !== 'missing') bases[target.id] = v.reported;
    if (v.points == null) audit.unknown = true;
    else audit.spent = (audit.spent || 0) + v.points;
    const ok=!!(v.restored&&!result.error&&result.text&&!v.blocked&&!cancelRequested&&Date.now()<job.deadline);
    audit.history=[{at:Date.now(),route:target.id,ok,status:v.status,ms:v.elapsed_ms,points:v.points,
      params:v.parameters,metrics:v.metrics,restored:v.restored},...(audit.history||[])].slice(0,60);
    audit.last = result.verification = v;
    if (v.blocked && !result.error) result.error = v.status === 'missing' ? ui.unverified : ui.mismatch;
  }
  delete result.evidence;
  delete result.attempted;
  if (failure) result.error = [result.error,failure].filter(Boolean).join(' ');
  if (result.error) {delete result.text;delete result.proposal;}
  if (audit.pendingFee && !context.marked) audit.unknown = true;
  audit.pendingFee = false;
  await chrome.storage.local.set({audit});
}

const workerId = crypto.randomUUID();
let running = false, busy = false, connecting = false, polling = false, stopping = false;
let loopTask = null;
let connection = null, currentTab = null, activeJob = null, cancelRequested = false;
let nativePort = null, nativeRequest = null, pollController = null;
let managedService = false, serverDirty = false, stopIncomplete = false;
let statusText = '反代未启动', detailText = '请填写连接配置，然后点击“启动反代”。';
let connectAttempt = 0;
const views = new Set();
const trafficCaptures = new Map();
const boot = chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
async function state() {
  const saved = await chrome.storage.local.get(['pairedConnection', 'cardUrl', 'recovery', 'policy']);
  const {last,spent,limit,strict,favorites,unknown,pendingFee,history,presets} = await getAudit();
  const recoveryRoute = (await chrome.storage.local.get('routeRecovery')).routeRecovery;
  return { menu, managing, policy:saved.policy??defaults, audit:{history,presets,last,spent,limit,strict,favorites,unknown:unknown||pendingFee&&!busy}, recoveryRoute,
    running, busy, connecting, polling, stopping, managedService, serverDirty, stopIncomplete, status: statusText, details: detailText,
    base: connection?.base || saved.pairedConnection?.base || 'http://127.0.0.1:43119',
    token: connection?.token || saved.pairedConnection?.token || '', cardUrl: saved.cardUrl || '',
    recovery: !!saved.recovery };
}
async function publish() {
  const value = await state();
  for (const view of views) { try { view.postMessage(value); } catch { views.delete(view); } }
  await chrome.action.setBadgeText({ text: busy ? '…' : running ? 'ON' : serverDirty ? '!' : '' });
}
function note(text, detail = '') { statusText = text; detailText = detail; void publish(); }
function buttons() { void publish(); }
async function recoveryUi(dirty = false) { serverDirty = dirty; void publish(); return (await chrome.storage.local.get('recovery')).recovery; }
function trusted(sender) { return sender?.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('bridge.html'); }
async function request(route, payload, signal) {
  if (!connection) throw new Error('本地服务尚未连接。');
  const res = await fetch(connection.base + route, {
    method: payload === undefined ? 'GET' : 'POST', cache: 'no-store', redirect: 'error',
    headers: { Authorization: 'Bearer ' + connection.token, 'X-Bridge-Worker': workerId, 'X-FY-Generation-Parameters': '1', 'X-FY-Routes': '1', 'X-FY-Controls':'1',
      ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    signal: signal || AbortSignal.timeout(10000),
  });
  if (res.status === 204) return null;
  const value = await res.json();
  if (!res.ok) throw new Error(value.error?.message || `本地服务 HTTP ${res.status}`);
  return value;
}
async function page(action, input, tabId = currentTab) {
  if (!Number.isInteger(tabId)) throw new Error('专用卡标签未连接。');
  if (action === 'cancel'||!policy.fullLog) {
    const result = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: fyPage, args: [action, input] });
    return result[0]?.result;
  }
  const channel = crypto.randomUUID();
  trafficCaptures.set(channel, { tabId, action, appId: input.appId, jobId: input.id || activeJob?.id || null });
  try {
    await chrome.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', func: fyTrafficRelay, args: [channel] });
    const result = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: fyPage, args: [action, { ...input, trafficChannel: channel }] });
    const value = result[0]?.result;
    if (!value || typeof value !== 'object') throw new Error('浏览器未返回桥接结果。');
    if (value.trafficLogIncomplete) console.error('FY traffic log is incomplete for capture:', channel);
    return value;
  } finally {
    trafficCaptures.delete(channel);
    await chrome.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', func: fyTrafficRelay, args: [channel, true] }).catch(() => {});
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.action !== 'traffic-record') return false;
  const capture = trafficCaptures.get(message.channel);
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !capture || sender.tab?.id !== capture.tabId) {
    reply({ ok: false, error: 'Traffic capture is no longer active.' }); return false;
  }
  const { tabId, ...metadata } = capture;
  request('/bridge/traffic', { captureId: message.channel, ...metadata, record: message.record })
    .then(() => reply({ ok: true }), error => {
      console.error('FY traffic log write failed:', error.message);
      reply({ ok: false, error: error.message });
    });
  return true;
});
async function findTab(appId, open = false) {
  let candidates = (await listCardTabs()).filter(item => item.card.appId === appId);
  if (!candidates.length && open) {
    const tab = await chrome.tabs.create({ url: `https://aifun.wiki/zh/explore/installed/${appId}?preview=1`, active: false });
    const deadline = Date.now() + 30000;
    while ((await chrome.tabs.get(tab.id)).status !== 'complete') {
      if (Date.now() >= deadline) throw new Error('专用卡加载超时，请检查登录和网络后重新连接。');
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    candidates = (await listCardTabs()).filter(item => item.card.appId === appId);
  }
  if (!candidates.length) throw new Error('未找到专用卡对话页，请在浏览器中打开该卡片后重试。');
  if (candidates.length > 1) throw new Error('同一张专用卡必须只保留一个对话标签；请关闭重复标签后重新连接。');
  return candidates[0].tab.id;
}
function closeNative() { const port = nativePort; nativePort = null; port?.disconnect(); }
async function nativeStart(base) {
  closeNative();
  const port = chrome.runtime.connectNative('local.fy.bridge'); nativePort = port;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { nativeRequest = null; closeNative(); reject(new Error('启动器响应超时，请运行统一安装器更新启动器。')); }, 75000);
    nativeRequest = { reject, timeout };
    port.onMessage.addListener(value => {
      if (nativePort !== port || !nativeRequest) return;
      clearTimeout(timeout); nativeRequest = null;
      if (!value?.ok || value.nativeProtocol !== 2 || value.base !== base || typeof value.token !== 'string' || !value.token.match(/^[A-Za-z0-9_-]{43}$/)) {
        closeNative(); reject(new Error(value?.error || '启动器版本不支持后台连接，请运行“安装FY反代.cmd”更新。')); return;
      }
      resolve(value);
    });
    port.onDisconnect.addListener(() => {
      const error = chrome.runtime.lastError;
      if (nativePort !== port) return;
      nativePort = null;
      if (nativeRequest) {
        clearTimeout(nativeRequest.timeout);
        nativeRequest.reject(new Error('本地启动器不可用，请运行“安装FY反代.cmd”。' + (error?.message || '')));
        nativeRequest = null;
      }
      if (running || busy) {
        running = false; pollController?.abort(); cancelRequested = true;
        if (activeJob) void page('cancel', { id: activeJob.id, appId: activeJob.appId }).catch(() => {});
        note('启动器连接中断', '请保留专用卡标签；如有配置备份，请先恢复原配置。');
      }
    });
    port.postMessage({ action: 'start', port: Number(new URL(base).port) });
  });
}
async function serviceStatus(base) {
  // Chrome keeps the MV3 worker alive while this native port is connected.
  const result = await nativeStart(base);
  connection = { base, token: result.token };
  await chrome.storage.local.set({ pairedConnection: connection });
  const status = await request('/bridge/status');
  if (status.service !== 'fy-bridge' || status.version !== 1 || status.routeProtocol !== 1 || status.probeProtocol !== 1 || status.controlsProtocol!==1 || status.serviceBuild!=='1.3.1') throw new Error('本地服务版本不匹配。');
  managedService = status.nativeManaged === true; serverDirty = status.dirty === true;
  return status;
}
async function connect(options = {}) {
  await boot;
  if (running || busy || connecting || polling || stopping || stopIncomplete) return;
  connecting = true;
  const attempt = ++connectAttempt;
  const ensureCurrent = () => { if (attempt !== connectAttempt || !nativePort) throw new Error('连接已取消或启动器连接已断开。'); };
  try {
    const saved = await chrome.storage.local.get(['pairedConnection', 'cardUrl', 'recovery']);
    if (saved.recovery) throw new Error('上次任务有配置备份，请先恢复；请求不会自动重发。');
    const address = options.cardUrl || saved.cardUrl;
    if (!address) { note('尚未配置专用卡', '请在连接配置中选择卡片或粘贴链接，然后点击“启动反代”。'); return; }
    const card = cardAddress(address);
    const base = serviceAddress(options.base || saved.pairedConnection?.base || 'http://127.0.0.1:43119');
    await chrome.storage.local.set({ cardUrl: card.url, pairedConnection: { base, token: saved.pairedConnection?.token || '' } });
    note('正在连接', '请等待连接完成，并保留专用卡标签。');
    policy=policyOf((await chrome.storage.local.get('policy')).policy??defaults);
    const status = await serviceStatus(base);
    ensureCurrent();
    if (status.dirty) throw new Error('服务需要恢复原配置，请先处理下方恢复提示。');
    if (status.active || status.queued || status.workerConnected) throw new Error('已有任务或其他连接尚未退出。请先在原连接停止反代；若刚重新加载插件，请稍候再试。');
    currentTab = await findTab(card.appId, true);
    ensureCurrent();
    const ready = await page('prepare', { appId: card.appId, deadline: Date.now() + 25000 });
    if (ready.error || !ready.original) throw new Error(ready.error || '无法读取专用卡，请确认已登录。');
    menu = {items:[],selected:null};
    await verifyRecovery(card.appId, await pick(card.appId));
    ensureCurrent();
    const configured = await request('/bridge/configure', { appId: card.appId, policy, models:menu.items });
    if (configured.appId !== card.appId) throw new Error('服务未确认专用卡。');
    ensureCurrent();
    connection.appId = card.appId;
    running = true; polling = true;
    note('反代已启动，等待客户端请求', '请保留 FY 卡片标签和浏览器。'); loopTask = loop();
  } catch (error) { note('未连接', '请处理以下问题后重新连接：' + error.message); closeNative(); }
  finally { connecting = false; void publish(); }
}
async function disconnect() {
  connectAttempt++;
  running = false; cancelRequested = true; pollController?.abort();
  if (activeJob) {
    note('正在停止并恢复原配置', '请等待恢复完成，不要关闭专用卡标签。');
    await page('cancel', { id: activeJob.id, appId: activeJob.appId }).catch(() => {});
  } else if (!polling && !stopping) closeNative();
}
async function stop() {
  if (stopping) return;
  if (connecting || busy && !polling) throw new Error('请等待当前操作完成后再停止反代。');
  stopping = true;
  stopIncomplete = true;
  note('正在停止反代', '请等待任务结束和原配置恢复，不要关闭专用卡标签。');
  try {
    await disconnect();
    if (loopTask) await loopTask;
    const saved = await chrome.storage.local.get('recovery');
    if (saved.recovery || serverDirty) throw new Error('请先使用下方恢复入口完成原配置恢复，再点击“停止反代”。');
    if (managedService) {
      await request('/bridge/shutdown', {});
      managedService = false;
    }
    closeNative();
    stopIncomplete = false;
    note('反代已停止', '点击“启动反代”可重新启动。');
  } catch (error) {
    stopIncomplete = serverDirty || !!(await chrome.storage.local.get('recovery')).recovery;
    note('反代停止未完成', '请处理以下问题：' + error.message);
  } finally { stopping = false; void publish(); }
}
async function saveConfiguration(options) {
  if (running || busy || connecting || polling || stopping || stopIncomplete) throw new Error('请先完成反代停止和原配置恢复，再保存配置。');
  const card = cardAddress(options.cardUrl);
  const base = serviceAddress(options.base);
  connecting = true;
  try {
    const saved = await chrome.storage.local.get(['pairedConnection', 'recovery']);
    if (saved.recovery || serverDirty) throw new Error('请先完成原配置恢复，再保存连接配置。');
    await chrome.storage.local.set({ cardUrl: card.url, pairedConnection: {
      base, token: saved.pairedConnection?.base === base ? saved.pairedConnection.token || '' : '',
    } });
    if (connection && connection.base !== base) {
      closeNative(); connection = null; managedService = false;
    }
    note('连接配置已保存', '点击“启动反代”使用已保存的配置。');
  } finally { connecting = false; void publish(); }
}
async function recover(manual = false) {
  if (running || busy || connecting || polling || stopping) throw new Error('请先停止反代并等待任务结束。');
  busy = true; void publish();
  try {
    const saved = await chrome.storage.local.get(['pairedConnection', 'recovery']);
    if (!manual) {
      if (!saved.recovery) throw new Error('没有配置备份。');
      currentTab = await findTab(saved.recovery.appId);
    }
    await serviceStatus(serviceAddress(saved.pairedConnection?.base || 'http://127.0.0.1:43119'));
    if (!manual) {
      const result = await page('recover', { ...saved.recovery, deadline: Date.now() + 25000 });
      if (result.error || result.restored !== true) throw new Error(result.error || '配置未恢复。');
    }
    await request('/bridge/unlock', { restored: true, confirm: 'configuration-restored' });
    await chrome.storage.local.remove('recovery'); serverDirty = false;
    note('原配置已恢复', stopIncomplete ? '点击“停止反代”完成关闭，然后可重新启动。' : '点击“启动反代”继续。');
  } finally { busy = false; closeNative(); void publish(); }
}
async function command(message) {
  await boot;
  if (managing && !['state','get-probe'].includes(message.action)) throw Error(ui.busy);
  switch (message.action) {
    case 'get-probe': return running ? request('/bridge/probe') : null;
    case 'start-probe': case 'load-models': case 'apply-model': case 'save-audit': case 'reset-cost':
    case 'set-preset': case 'save-policy': case 'favorite': case 'accept': await manage(message); break;
    case 'state': return state();
    case 'connect': await connect({ base: message.base, cardUrl: message.cardUrl }); break;
    case 'save-config': await saveConfiguration({ base: message.base, cardUrl: message.cardUrl }); break;
    case 'stop': await stop(); break;
    case 'restore': await recover(); break;
    case 'unlock': await recover(true); break;
    default: throw new Error('不支持的扩展操作。');
  }
  return state();
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!trusted(sender)) return false;
  command(message).then(value => reply({ ok: true, value }), error => reply({ ok: false, error: error.message })); return true;
});
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'fy-settings' || !trusted(port.sender)) { port.disconnect(); return; }
  views.add(port); port.onDisconnect.addListener(() => views.delete(port)); void publish();
});
chrome.tabs.onRemoved.addListener(tabId => {
  if (tabId !== currentTab || (!running && !busy)) return;
  running = false; cancelRequested = true; pollController?.abort();
  note('专用卡标签已关闭，反代已停止', busy ? '请先在 FY 查看已有结果；如有恢复提示，请先恢复原配置。' : '需要继续使用时，请点击“启动反代”。');
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (tabId !== currentTab || !change.url || (!running && !busy)) return;
  try { if (cardAddress(change.url).appId === connection?.appId) return; } catch { /* The card was left. */ }
  running = false; cancelRequested = true; pollController?.abort();
  note('已离开专用卡对话页，反代已停止', busy ? '请先在 FY 查看已有结果；如有恢复提示，请先恢复原配置。' : '需要继续使用时，请点击“启动反代”。');
});
chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL('bridge.html');
  const existing = (await chrome.tabs.query({})).find(tab => tab.url === url);
  if (existing) await chrome.tabs.update(existing.id, { active: true });
  else await chrome.tabs.create({ url });
});
async function perform(job) {
  busy = true;
  activeJob = job;
  cancelRequested = false;
  buttons();
  let result = { error: '请求尚未发送。', restored: true };
  let context;
  let backupWritten = false, inRun = false, monitoring = false;
  const cancelPage = async () => {
    if (inRun && currentTab != null) await page('cancel', { id: job.id, appId: job.appId }).catch(() => {});
  };
  const monitor = setInterval(async () => {
    if (monitoring) return;
    monitoring = true;
    try {
      const state = await request('/bridge/jobs/' + encodeURIComponent(job.id));
      if(activeJob!==job)return;
      if (state.cancelled || !running || Date.now() >= state.deadline) { cancelRequested = true; await cancelPage(); }
    } catch { if(activeJob===job){cancelRequested = true; await cancelPage();} }
    finally { monitoring = false; }
  }, 2000);
  try {
    note('正在准备专用卡', '请保留专用卡标签，等待生成开始。');
    if (job.appId !== connection.appId) throw new Error('服务的专用卡与后台选择不同，请停止反代后重新连接。');
    currentTab = await findTab(job.appId);
    if ((await chrome.storage.local.get('recovery')).recovery) throw new Error('尚有未恢复的配置备份。');
    context = await beginRoute(job);
    if(cancelRequested||!running||Date.now()>=job.deadline)throw Error('请求在生成前已取消或超时。');
    if (context.restore) await pick(job.appId,context.target,context.original);
    context.legacy=await applyParameters(job,context);
    const prepared = await page('prepare', { appId: job.appId, generation: context.legacy, deadline: Math.min(job.deadline, Date.now() + 20000) });
    if (prepared.error || !prepared.original) throw new Error(prepared.error || '无法取得原配置备份。');
    if (Object.keys(job.generation ?? {}).length && prepared.generationProtocol !== 1) throw new Error('页面适配器尚未更新，无法传递生成参数；请重新加载扩展。未开始生成。');
    if (cancelRequested || !running || Date.now() >= job.deadline) throw new Error('请求在生成前已取消或超时。');
    // Persist only the original configuration, not the incoming prompt/query.
    if (prepared.conversationId !== null && (typeof prepared.conversationId !== 'string' || !prepared.conversationId)) throw new Error('网站当前会话格式不受支持，未发起生成。');
    await chrome.storage.local.set({ recovery: { appId: job.appId, conversationId: prepared.conversationId, original: prepared.original, jobId: job.id } });
    backupWritten = true;
    const finalState = await request('/bridge/jobs/' + encodeURIComponent(job.id));
    if (finalState.cancelled || cancelRequested || !running || Date.now() >= job.deadline) throw new Error('请求在生成前已取消或超时。');
    note('正在生成回复', '请保持专用卡标签打开，不要切换会话。');
    if (context.audit.pendingFee) context.audit.unknown = true;
    context.audit.pendingFee = true;
    await chrome.storage.local.set({audit:context.audit});
    if(cancelRequested||!running||Date.now()>=job.deadline){
      context.audit.pendingFee=false;
      throw Error('请求在生成前已取消或超时。');
    }
    context.marked = true;
    inRun = true;
    result = { restored: false, error: '页面任务中断，恢复状态未知。' };
    result = await page('run', { id:job.id,appId:job.appId,deadline:job.deadline,system:job.system,query:job.query,generation:context.legacy, conversationId: prepared.conversationId, original: prepared.original });
    inRun = false;
  } catch (error) {
    result = { error: String(error.message || '桥接失败'), restored: !inRun };
  } finally {
    // A slow parameter restore can exceed the server's 15 s heartbeat window.
    // Keep the lease until the recovery checks finish, even on cancellation.
    if (result.streamFailure) {
      // Session-only evidence belongs to the failed job, never to a retry.
      // Storage failure must not interrupt configuration recovery/result delivery.
      try { if(policy.fullLog)await chrome.storage.session.set({ lastStreamFailure: { jobId: job.id, ...result.streamFailure } }); }
      catch (error) { console.warn('FY stream diagnostics could not be saved:', error.message); }
      delete result.streamFailure;
    }
    if (context) {
      try { await endRoute(job,context,result,inRun); }
      catch { result.error = ui.recovery; delete result.text; running = false; }
    }
    clearInterval(monitor);
    if (backupWritten && result.restored === true) {
      try { await chrome.storage.local.remove('recovery'); }
      catch { result.error=ui.recovery; delete result.text; running=false; }
    }
    if (result.restored !== true) running = false;
    try {
      const reply = await request('/bridge/result', { id: job.id, ...result });
      if (reply.dirty) running = false;
      note(result.error ? '本次请求失败' : '本次请求已返回，等待客户端请求', result.error ? '请先查看已有结果，并处理以下问题：' + result.error : '请保留卡片标签和浏览器。');
      await recoveryUi(reply.dirty);
    } catch (error) {
      running = false;
      note('结果回传失败', '请先查看客户端和 FY 的已有结果，再恢复连接。错误详情：' + error.message);
      await recoveryUi(true);
    }
    activeJob = null;
    busy = false;
    buttons();
  }
}

async function loop() {
  try {
    while (running) {
      pollController = new AbortController();
      const timeout = setTimeout(() => pollController?.abort(), 25000);
      let job;
      try { job = await request('/bridge/claim', undefined, pollController.signal); }
      finally { clearTimeout(timeout); pollController = null; }
      if (job) {
        while (managing) await new Promise(resolve=>setTimeout(resolve,80));
        await perform(job);
      }
    }
  } catch (error) {
    const intended = !running;
    running = false;
    if (!intended) note('连接已停止', '请处理以下问题后重新连接：' + error.message);
  } finally {
    running = false;
    if (!busy) await request('/bridge/disconnect', {}).catch(() => {});
    polling = false; if (!stopping) closeNative();
    buttons();
  }
}
