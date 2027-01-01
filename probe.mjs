// No network client or credentials are passed to Dubias. Only generated
// challenges and the corresponding replies cross this module boundary.
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';

let loaded;
async function load() {
  const sdk = await import('./vendor/dubias/sdk.mjs');
  const source = fileURLToPath(new URL('./vendor/dubias/', import.meta.url));
  const bank = JSON.parse(await readFile(new URL('./vendor/dubias/unified_bank.json', import.meta.url),'utf8'));
  const detector = await sdk.loadDetector({source});
  return {sdk, detector, ids:new Set(bank.models.map(m=>m.id))};
}
function bill(round,v) {
  if (Number.isFinite(v?.points)) round.points += v.points;
  else round.unknown = true;
}
export async function sampleRoute(round,ask) {
  let stage = 'probeMissing';
  try {
    const {sdk,detector,ids} = loaded ??= await load();
    const tasks = sdk.generateChallenges(3);
    if (tasks.length!==3 || !tasks.every(t=>t.prompt && Number.isInteger(t.expected_count))) throw Error();
    round.bank = detector.builtAt;
    round.listed = ids.has(round.target.name);
    stage = 'probeFailed';
    const outputs=[], sequences=new Set();
    for (const task of tasks) {
      let reply;
      try { reply=await ask(task.prompt); }
      catch(e) { bill(round,e.verification); throw e; }
      const v=reply.verification;
      bill(round,v);
      if (!v?.routeConfirmed || v.blocked || !['match','baseline'].includes(v.status) ||
          v.selected.id!==round.target.id || v.reported.name!==round.target.name ||
          v.reported.provider!==round.target.provider || reply.finishReason!=='stop') throw Error();
      round.done++;
      const nums=sdk.parseNumbers(reply.text);
      if (nums.length<task.expected_count) round.short = true;
      const key = nums.join(',');
      if (sequences.has(key)) { round.state='repeat'; return; }
      sequences.add(key);
      outputs.push({text:reply.text,expected_count:task.expected_count});
    }
    const a=detector.analyze(outputs,{strict:true});
    if (round.short || a.decision!=='scored' || a.used_outputs!==3 || !a.prediction ||
        a.probability_status!=='reference_calibrated' || !Number.isFinite(a.probability)) {
      round.state='weak'; return;
    }
    // SDK 0.4.0 marks every closed-set score insufficient for identity
    // proof. Use the published 75% guidance for ranking only.
    round.top=a.prediction;
    round.probability=a.probability;
    round.state=a.probability<0.75 ? 'weak' : !round.listed ? 'absent' : round.target.name===a.prediction ? 'agree' : 'other';
  } catch { round.state=stage; }
  finally { round.at=Date.now(); }
}
