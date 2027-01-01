// Serialized by chrome.scripting in the isolated world of the one configured card.
export async function fyParameters(appId,route,patch,expected,strict) {
  const labels={'温度':'temperature','Top_P':'top_p','Top K':'top_k','存在惩罚':'presence_penalty',
    '频率惩罚':'frequency_penalty','最大回复长度':'max_tokens','上下文长度':'context','思考预算':'thinking_budget'};
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const all=(el,q)=>[...el.querySelectorAll(q)].filter(e=>e.getBoundingClientRect().width && e.getBoundingClientRect().height);
  const unique=a=>a.length===1?a[0]:null;
  const named=(el,q,t)=>unique(all(el,q).filter(e=>e.innerText.trim()===t));
  let stage='ENTRY',panel=null;
  const wait=async fn=>{
    const end=Date.now()+6500;
    do {const x=fn(); if(x)return x; await delay(100)}while(Date.now()<end);
    throw Error('panelFail');
  };
  const check=()=>{
    if(location.origin!=='https://aifun.wiki' || !location.pathname.replace(/\/$/,'').endsWith('/explore/installed/'+appId))
      throw Error('changed');
    if(all(document,'[role=dialog]').some(e=>e!==panel && e.dataset.state!=='closed')) throw Error('busy');
  };
  const dialog=()=>unique(all(document,'[role=dialog]').filter(e=>e.dataset.state!=='closed'&&named(e,'h2','模型参数')));
  async function open(){
    stage='MENU'; check();
    const trigger=await wait(()=>unique(all(document,'.sticky button[data-slot="dropdown-menu-trigger"]').filter(e=>e.querySelector('svg.lucide-settings'))));
    if(trigger.getAttribute('aria-expanded')==='true') throw Error('busy');
    trigger.dispatchEvent(new PointerEvent('pointerdown',{button:0,buttons:1,pointerType:'mouse',bubbles:true,cancelable:true}));
    trigger.dispatchEvent(new PointerEvent('pointerup',{button:0,buttons:0,pointerType:'mouse',bubbles:true,cancelable:true}));
    const item=await wait(()=>named(document,'[role=menuitem]','模型参数'));
    item.click();
    stage='DIALOG';
    panel=await wait(dialog);
    await wait(()=>panel.querySelector('[role=slider]'));
    await delay(220);
    const parts=panel.innerText.split(/\n/).map(x=>x.trim()).filter(Boolean);
    stage='BIND';
    if(!parts.includes(route.provider)||!parts.includes(route.name))throw Error('changed');
  }
  const read=()=>{
    const data={},nodes={};
    for(const el of all(panel,'[role=slider]')){
      const row=el.closest('[data-slot=slider]')?.parentElement?.parentElement;
      const key=labels[row?.querySelector('p')?.innerText.trim()];
      if(!key || data[key]!=null || !el.hasAttribute('aria-valuenow')) throw Error('panelFail');
      data[key]=Number(el.getAttribute('aria-valuenow'));
      nodes[key]=el;
    }
    if(!Object.keys(data).length || Object.values(data).some(n=>!Number.isFinite(n)))throw Error('panelFail');
    return {data,nodes};
  };
  const eq=(a,b)=>Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>a[k]===b[k]);
  const close=async save=>{
    stage=save?'SAVE':'CLOSE';
    check();
    const button=named(panel,'button',save?'保存':'Close');
    if(!button || button.disabled) throw Error('panelFail');
    button.click();
    // Closed sheets may still cover the picker until the exit animation ends.
    await wait(()=>!panel.isConnected || !panel.getBoundingClientRect().width || !panel.getBoundingClientRect().height);
    await wait(()=>!all(document,'[role=dialog]').length);
    panel=null;
    await delay(350);
  };
  async function adjust(k,value){
    const el=read().nodes[k];
    const slider=el.closest('[data-slot=slider]');
    const min=Number(el.getAttribute('aria-valuemin')),max=Number(el.getAttribute('aria-valuemax'));
    const now=()=>Number(el.getAttribute('aria-valuenow'));
    const key=code=>el.dispatchEvent(new KeyboardEvent('keydown',{key:code,code,bubbles:true,cancelable:true}));
    if(now()===value)return;
    if(slider.getAttribute('aria-disabled')==='true'||value<min||value>max)throw Error('badParam');
    if(value===min || value===max)key(value===min?'Home':'End');
    else {
      const box=slider.getBoundingClientRect();
      const base={bubbles:true,cancelable:true,pointerType:'mouse',pointerId:1,isPrimary:true,
        clientX:box.left+box.width*(value-min)/(max-min),clientY:box.top+box.height/2,button:0};
      for(const kind of ['pointerdown','pointerup']) slider.dispatchEvent(new PointerEvent(kind,{...base,buttons:kind==='pointerup'?0:1}));
    }
    await Promise.resolve();
    if(now()===value)return;
    // Radix uses page keys for ten increments. Always observe the updated value.
    let edge=0;
    if(Math.min(value-min,max-value)<Math.abs(value-now())){
      key(value-min<max-value?'Home':'End');await Promise.resolve();
    }
    const pageStep={temperature:1,top_p:0.1,presence_penalty:1,frequency_penalty:1}[k]??10;
    let step=pageStep;
    for(let i=0;i<7000&&now()!==value;i++){
      const before=now(),d=value-before;
      const page=Math.abs(d)+1e-9>=step;
      key(page?(d>0?'PageUp':'PageDown'):(d>0?'ArrowRight':'ArrowLeft'));
      await Promise.resolve();
      if(now()===before)await delay(25);
      const diff=Math.abs(now()-before);
      if(page&&diff>0)step=diff;
      if(!diff || Math.abs(value-now())>=Math.abs(d)-1e-9){if(++edge>=3)break;}
      if(i%500===499)check();
    }
    if(now()!==value)throw Error('badParam');
  }
  try{
    await open();
    const {data:original,nodes}=read();
    if(expected&&!eq(original,expected))throw Error('changed');
    const wanted={...original};
    for(const [k,n] of Object.entries(patch||{})){
      if(!Object.hasOwn(nodes,k))throw Error('unsupportedParam');
      const max=Number(nodes[k].getAttribute('aria-valuemax'));
      wanted[k]=k==='max_tokens'&&!strict?Math.min(max,n):n;
    }
    if(!eq(original,wanted)){
      for(const k of Object.keys(wanted)){stage='SET_'+k;await adjust(k,wanted[k]);}
      if(!eq(read().data,wanted))throw Error('panelFail');
      await close(true);
      await open();
      stage='VERIFY';
      if(!eq(read().data,wanted))throw Error('panelFail');
    }
    await close(false);
    return {data:wanted};
  }catch(err){
    const code=stage;
    if(panel&&panel.dataset.state!=='closed'&&dialog()===panel)try{await close(false)}catch{}
    return {error:err.message,stage:code};
  }
}
