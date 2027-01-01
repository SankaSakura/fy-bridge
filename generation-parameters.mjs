import { BridgeError } from './protocol-error.mjs';
import { pickNumbers } from './extension/controls.js';
export function generationParameters(body) {
  try { return pickNumbers(body); }
  catch (e) { throw new BridgeError(400,'invalid_parameter',e.message); }
}
