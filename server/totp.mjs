// Time-based one-time codes (RFC 6238, SHA-1, 6 digits, 30 seconds), as authenticator apps make them. A code is
// spent once per person, so a code read over a shoulder cannot confirm a second launch.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const STEP_SECONDS = 30;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function newSecret() {
  return [...randomBytes(20)].map((b) => ALPHABET[b % 32]).join('');
}

function base32(secret) {
  let bits = '';
  for (const ch of secret.replace(/=+$/, '').toUpperCase()) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) throw new Error('Bad base32 secret');
    bits += v.toString(2).padStart(5, '0');
  }
  return Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
}

export function totpAt(secret, time = Date.now(), offset = 0) {
  const counter = Math.floor(time / 1000 / STEP_SECONDS) + offset;
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', base32(secret)).update(msg).digest();
  const at = mac[mac.length - 1] & 0xf;
  const code = (mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000;
  return { code: String(code).padStart(6, '0'), counter };
}

// Accepts the current code and the one either side of it, for clock drift. Returns false for a code already spent.
export function createTotpChecker(secret) {
  const spent = new Map(); // person -> last counter used
  return function check(person, code, time = Date.now()) {
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return false;
    for (const offset of [0, -1, 1]) {
      const { code: expected, counter } = totpAt(secret, time, offset);
      if (timingSafeEqual(Buffer.from(expected), Buffer.from(code))) {
        if ((spent.get(person) ?? -Infinity) >= counter) return false;
        spent.set(person, counter);
        return true;
      }
    }
    return false;
  };
}
