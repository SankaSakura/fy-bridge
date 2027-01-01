// Runs in an isolated world in the configured tab. Read visible FY options only.
export async function pickRoute(appId, target, expected) {
  const visible = e => e && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0;
  const all = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const one = list => list.length === 1 ? list[0] : null;
  let stage = 'CARD';
  const wait = async (fn, ms=8000) => {
    const value = fn();
    if (value) return value;
    return new Promise((resolve,reject)=>{
      const finish = (answer,error) => {
        clearInterval(interval); clearTimeout(timer); observer.disconnect();
        if (error) reject(error); else resolve(answer);
      };
      const test = () => {
        try { const answer=fn(); if (answer) finish(answer); }
        catch (error) { finish(null,error); }
      };
      const observer = new MutationObserver(test);
      observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['aria-selected','data-state','class']});
      const timer = setTimeout(()=>finish(null,Error('noMenu')),ms);
      const interval = setInterval(test,200);
    });
  };
  // FY's tab list handles the primary press before click. Avoid changing focus.
  const activate = element => {
    if (!element || element.getAttribute('aria-selected')==='true') return;
    element.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,button:0,buttons:1,view:window}));
    element.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true,button:0,view:window}));
    if (element.isConnected && element.getAttribute('aria-selected')!=='true') element.click();
  };
  const check = (ownMenu=null) => {
    if (location.origin !== 'https://aifun.wiki' || !location.pathname.replace(/\/$/,'').endsWith('/explore/installed/'+appId))
      throw Error('noCard');
    if (all(document,'[role=dialog],button[aria-label*=停止生成],button[title*=停止生成]').some(e => e !== ownMenu) ||
      all(document,'button').some(b=>b.innerText.trim()==='停止生成')) throw Error('busy');
  };
  const trigger = () => one(all(document,'.sticky [data-slot="popover-trigger"]').filter(e =>
    e.innerText.trim() && (e.querySelector('div.cursor-pointer') || e.matches('div.cursor-pointer'))));
  const popup = () => one(all(document,'[data-slot="popover-content"]').filter(e =>
    e.dataset.state !== 'closed' && e.querySelector('.model-selector-sheet-scroll')));
  const tab = (p,label) => one(all(p,'[role="tab"]').filter(e => e.innerText.trim()===label));
  const read = p => {
    const rows = all(p,'[data-slot="accordion-content"]>div>div');
    const options = new Map();
    let current = null;
    for (const row of rows) {
      const provider = row.closest('[data-slot="accordion-item"]')?.querySelector('h3')?.innerText.trim();
      const node = row.querySelector(':scope>div>div');
      const name = node?.innerText.trim();
      const price = Number(row.innerText.match(/价格系数[：:]\s*([\d.]+)/)?.[1]);
      if (!provider || !name || !Number.isFinite(price)) continue;
      const id = 'fy/' + encodeURIComponent(provider) + '/' + encodeURIComponent(name);
      if (options.has(id)) throw Error('noMenu');
      const item = {provider,name,id,price};
      options.set(id,{item,node});
      if (row.innerText.includes('当前模型')) {
        if (current) throw Error('noMenu');
        current = item;
      }
    }
    return current && options.size ? {current,options,panel:p} : null;
  };
  let owned = false, initial;
  // Radix may retain a closing sheet (and the old "current" row) during exit.
  const settle = () => new Promise(resolve => setTimeout(resolve,260));
  const closed = () => !popup() && trigger()?.dataset.state === 'closed';
  async function closeMenu() {
    if (!owned) return;
    const p = popup();
    if (p && initial && initial !== '全部') {
      activate(tab(p,initial));
      await settle();
    }
    if (popup()) {
      const b = trigger();
      (b?.querySelector('div.cursor-pointer')||b)?.click();
    }
    await wait(closed);
    owned = false;
    await settle();
  }
  async function open() {
    check();
    stage = 'IDLE';
    if (popup()) throw Error('busy');
    stage = 'TRIGGER';
    const button = await wait(trigger);
    stage = 'OPEN';
    (button.querySelector('div.cursor-pointer')||button).click(); owned = true;
    const p = await wait(popup);
    stage = 'PRO';
    const pro = await wait(()=>p.querySelector('[role="radio"][aria-checked="true"]'));
    if (!pro?.innerText.includes('Pro')) throw Error('noMenu');
    stage = 'FILTER';
    const filter = await wait(()=>tab(p,'全部'));
    initial ??= p.querySelector('[role="tab"][aria-selected="true"]')?.innerText.trim();
    stage = 'ALL';
    activate(filter);
    await wait(()=>tab(p,'全部')?.getAttribute('aria-selected') === 'true');
    stage = 'ROWS';
    await settle();
    return await wait(()=>read(p));
  }
  try {
    let view = await open();
    if (expected && (view.current.id !== expected.id || view.current.price !== expected.price)) throw Error('stale');
    if (target) {
      const choice = view.options.get(target.id);
      if (!choice || target.price !== choice.item.price) throw Error('stale');
      if (target.id !== view.current.id) {
        stage = 'SWITCH';
        if (!owned || view.panel !== popup() || !view.panel.contains(choice.node)) throw Error('stale');
        // The Pro picker itself has role=dialog. Reject all other dialogs.
        check(view.panel);
        (choice.node.querySelector('span.truncate')||choice.node).click();
        await wait(closed,8000);
        owned = false;
        stage = 'CURRENT';
        await wait(()=>trigger()?.innerText.includes(target.name));
        // Same-name providers share the trigger caption. Only the marked row
        // distinguishes them. Re-read without repeating the selection click.
        for (let i=0;i<3;i++) {
          await settle();
          view = await open();
          if (view.current.id === target.id) break;
          if (view.current.id !== expected?.id) throw Error('failed');
          await closeMenu();
        }
        if (view.current.id !== target.id || view.current.price !== target.price) throw Error('failed');
      }
    }
    return {selected:view.current, items:[...view.options.values()].map(v=>v.item)};
  } catch (e) { return {error: e.message,stage}; }
  finally {
    try { await closeMenu(); }
    catch { return {error:'failed',stage:'CLOSE'}; }
  }
}
