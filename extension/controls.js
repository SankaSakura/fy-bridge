import { ui } from './model-tools.js';

export const ranges={
  thinking_budget:[0,100000,1,ui.budget], context:[1,1048576,1,ui.context],
  max_tokens:[1,Number.MAX_SAFE_INTEGER,1,ui.max], temperature:[0,2,0.01,ui.temp],
  top_p:[0,1,0.01,'Top P'], top_k:[0,1000,1,'Top K'],
  presence_penalty:[-2,2,0.01,ui.presence],frequency_penalty:[-2,2,0.01,ui.frequency]
};
export function pickNumbers(body) {
  const params={};
  for (const [key,[lo,hi,step]] of Object.entries(ranges)) {
    const n=body[key];
    if(n==null)continue;
    if(!Number.isFinite(n)||n<lo||n>hi||Math.abs(n/step-Math.round(n/step))>1e-7)throw Error(ui.badParam);
    params[key]=n;
  }
  return params;
}
export const defaults={fullLog:false,filter:true,coding:false,projects:[],timeout:180};
export function policyOf(p){
  if(!p||!['fullLog','filter','coding'].every(k=>typeof p[k]==='boolean')||
    !Array.isArray(p.projects)||p.projects.length>100||
    !p.projects.every(x=>typeof x==='string'&&/^[\p{L}\p{N}_.-]{1,64}$/u.test(x))||
    !Number.isInteger(p.timeout)||p.timeout<30||p.timeout>1800)throw Error(ui.policyFail);
  return {fullLog:p.fullLog,filter:p.filter,coding:p.coding,projects:[...new Set(p.projects)],timeout:p.timeout};
}
export function sameParams(a,b){
  return !!a&&!!b&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>a[k]===b[k]);
}
const obj=x=>x!==null && typeof x==='object'&&!Array.isArray(x);
const kinds=['string','number','integer','boolean','null','array','object'];
export function schemaOK(s,depth=0){
  if(depth>10||!obj(s)||!kinds.includes(s.type))return false;
  const keys=['type','description','enum',...(s.type==='object'?['properties','required','additionalProperties']:s.type==='array'?['items']:[])];
  if(Object.keys(s).some(k=>!keys.includes(k))||s.description!==undefined&&typeof s.description!=='string')return false;
  if(s.enum!==undefined){
    if(['object','array'].includes(s.type)||!Array.isArray(s.enum)||!s.enum.length||
       new Set(s.enum).size!==s.enum.length||!s.enum.every(v=>conforms(v,{type:s.type})))return false;
  }
  if(s.type==='array')return schemaOK(s.items,depth+1);
  if(s.type==='object')return obj(s.properties)&&Object.values(s.properties).every(x=>schemaOK(x,depth+1))&&
    (s.required===undefined||Array.isArray(s.required)&&new Set(s.required).size===s.required.length&&s.required.every(k=>typeof k==='string'&&Object.hasOwn(s.properties,k)))&&
    (s.additionalProperties===undefined||typeof s.additionalProperties==='boolean');
  return true;
}
export function conforms(value,s){
  if(s.enum&&!s.enum.includes(value))return false;
  if(s.type==='object')return obj(value)&&(s.required||[]).every(k=>Object.hasOwn(value,k))&&
    Object.entries(value).every(([k,v])=>Object.hasOwn(s.properties,k)?conforms(v,s.properties[k]):s.additionalProperties!==false);
  if(s.type==='array')return Array.isArray(value)&&value.every(x=>conforms(x,s.items));
  if(s.type==='integer')return Number.isSafeInteger(value);
  if(s.type==='number')return Number.isFinite(value);
  return s.type==='null'?value===null:typeof value===s.type;
}
export function validateOutput(text,contract){
  if(!contract)return null;
  const v=JSON.parse(text);
  if(!obj(v))throw Error(ui.format);
  if(contract.schema&&!conforms(v,contract.schema))throw Error(ui.format);
  if(contract.tools){
    if(!contract.required&&Object.keys(v).length===1&&typeof v.answer==='string')return null;
    const fn=contract.tools.find(t=>t.name===v.name);
    if(!fn||Object.keys(v).length!==2||!conforms(v.arguments,fn.parameters))throw Error(ui.format);
    return {name:fn.name,arguments:v.arguments};
  }
  return null;
}
