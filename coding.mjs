import { ui } from './extension/model-tools.js';
import { ranges, schemaOK, policyOf } from './extension/controls.js';
import { BridgeError } from './protocol-error.mjs';
export const allowed=new Set(['model','messages','stream','stream_options','n','fy_mode','fy_timeout','fy_project',
  'response_format','tools','tool_choice',...Object.keys(ranges)]);
const fields=(o,keys)=>o && typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k));
const named=f=>typeof f?.name==='string'&&/^[\w-]{1,64}$/.test(f.name);
const reject=(msg=ui.invalid)=>{throw new BridgeError(400,'unsupported_request',msg)};
export function readPolicy(p){
  try{return policyOf(p)}catch{reject(ui.policyFail)}
}
const sensitive=/-----BEGIN (?:[\w ]+ )?PRIVATE KEY-----|(?:sk-|gh[pousr]_|github_pat_|AIza)[\w-]{16,}|Bearer\s+[\w.+/=-]{12,}|(?:api[_-]?key|password|access_token|secret)["'\\ ]*[:=][\\"' ]*[^\s\\"']{8,}/i;
export function checkSensitive(text){
  if(sensitive.test(text))throw new BridgeError(400,'sensitive_input',ui.blocked);
}
export function checkRequest(b,p){
  if(!b||typeof b!=='object'||Array.isArray(b))reject();
  if(p.projects.length&&!p.projects.includes(b.fy_project))throw new BridgeError(403,'project_denied',ui.denied);
  if(p.filter)checkSensitive(JSON.stringify(b));
  if(b.fy_mode!==undefined&&b.fy_mode!=='coding')reject();
  const coding=p.coding||b.fy_mode==='coding';
  for(const k of Object.keys(b)){
    if(!allowed.has(k)&&(coding||/reason|think|effort|budget|^generation_?config$|^max_(?:completion|output)_tokens$|^system|^functions?$|^function_call$/i.test(k)))reject(ui.unsupportedParam);
    if(coding&&Object.hasOwn(ranges,k)&&b[k]==null)reject();
  }
  const timeout=b.fy_timeout===undefined?p.timeout:b.fy_timeout;
  if(!Number.isInteger(timeout)||timeout<30||timeout>1800)reject();
  const opts={coding,timeout,contract:null};
  if(!['tools','tool_choice','response_format'].some(k=>Object.hasOwn(b,k)))return opts;
  if(!coding)reject();
  const fmt=b.response_format;
  if(fmt!==undefined){
    if('tools' in b||'tool_choice' in b)reject();
    if(fmt?.type==='json_object'&&fields(fmt,['type']))opts.contract={};
    else {
      const j=fmt?.json_schema;
      if(fmt?.type!=='json_schema'||!fields(fmt,['type','json_schema'])||!named(j)||
        !fields(j,['name','schema','strict','description'])||(j.strict!==undefined&&j.strict!==true)||
        (j.description!==undefined&&typeof j.description!=='string')||j.schema?.type!=='object'||!schemaOK(j.schema))reject();
      opts.contract={schema:j.schema};
    }
  }else{
    if(!Array.isArray(b.tools)||!b.tools.length||b.tools.length>32||![undefined,'auto','required'].includes(b.tool_choice))reject();
    const tools=b.tools.map(t=>{
      const fn=t?.function;
      if(t?.type!=='function'||!fields(t,['type','function'])||!named(fn)||!fields(fn,['name','description','parameters','strict'])||
        (fn.strict!==undefined&&typeof fn.strict!=='boolean')||fn.parameters?.type!=='object'||!schemaOK(fn.parameters)||fn.description!==undefined&&typeof fn.description!=='string')reject();
      return fn;
    });
    if(new Set(tools.map(t=>t.name)).size!==tools.length)reject();
    opts.contract={tools,required:b.tool_choice==='required'};
  }
  return opts;
}
export function instructions(c){
  if(!c)return '';
  const json='Return exactly one JSON object, without Markdown. ';
  if(!c.tools)return json+(c.schema?'Match this JSON schema: '+JSON.stringify(c.schema):'');
  return json+'Only propose an action as {"name":string,"arguments":object}. Do not execute it. '+
    (c.required?'':'Alternatively return {"answer":string}. ')+'Available functions: '+JSON.stringify(c.tools);
}
