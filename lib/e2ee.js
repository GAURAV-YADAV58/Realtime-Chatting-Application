import { HttpError } from './errors.js';

// The server never decrypts anything. It only checks that an encrypted envelope is well formed and
// that it carries a wrapped key for exactly the chat's current members, so nobody is left unable to read it
// and nobody outside the chat gets a key. The format is described in docs/CONTRACT.md.
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const LIMITS = { s: 64, iv: 32, ct: 70000 };

export function parseEnvelope(text) {
  try {
    const env = JSON.parse(text);
    return env && env.v === 1 ? env : null;
  } catch {
    return null;
  }
}

export function checkEnvelope(raw, memberIdList) {
  const env = typeof raw === 'string' ? parseEnvelope(raw) : raw;
  const bad = () => new HttpError(400, 'Messages must be end-to-end encrypted. Please reload the page and try again.');
  if (!env || typeof env !== 'object' || env.v !== 1) throw bad();
  for (const [k, max] of Object.entries(LIMITS)) {
    if (typeof env[k] !== 'string' || !env[k] || env[k].length > max || !B64.test(env[k])) throw bad();
  }
  if (!env.keys || typeof env.keys !== 'object' || Array.isArray(env.keys)) throw bad();
  const ids = Object.keys(env.keys).sort();
  const want = [...memberIdList].sort();
  if (ids.length !== want.length || ids.some((id, i) => id !== want[i])) {
    throw new HttpError(409, 'The people in this chat changed. Your message was not sent; please send it again.');
  }
  for (const id of ids) {
    const k = env.keys[id];
    if (typeof k !== 'string' || !k || k.length > 200 || !B64.test(k)) throw bad();
  }
  return JSON.stringify({ v: 1, s: env.s, iv: env.iv, ct: env.ct, keys: env.keys });
}

// A public key bundle as the browser makes it (see components/crypto.js).
export function checkKeyBundle(b) {
  const ok =
    b &&
    typeof b === 'object' &&
    [['publicKey', 200], ['encryptedPrivateKey', 2000], ['keySalt', 64], ['keyIv', 32]].every(
      ([k, max]) => typeof b[k] === 'string' && b[k].length > 0 && b[k].length <= max && B64.test(b[k]),
    );
  if (!ok) throw new HttpError(400, 'The encryption keys are not valid. Please reload and try again.');
  return { publicKey: b.publicKey, encryptedPrivateKey: b.encryptedPrivateKey, keySalt: b.keySalt, keyIv: b.keyIv };
}
