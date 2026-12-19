// An append-only audit log whose entries are chained by SHA-256: each entry's hash covers its content and the hash
// before it, so editing, removing or reordering any entry breaks every hash after it, and verify() finds where.

import { createHash } from 'node:crypto';

const GENESIS = '0'.repeat(64);

function hashOf(entry) {
  const { hash: _ignored, ...content } = entry;
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

export function createAuditLog() {
  const entries = [];
  return {
    entries,
    // actor: who acted (pilot, officer, system); action: what happened; detail: plain JSON.
    append(actor, action, detail = {}) {
      const entry = {
        seq: entries.length + 1,
        time: new Date().toISOString(),
        actor,
        action,
        detail,
        prev: entries.at(-1)?.hash ?? GENESIS,
      };
      entry.hash = hashOf(entry);
      entries.push(entry);
      return entry;
    },
    // Recomputes the chain. Returns { ok: true, count } or the first entry that does not hold.
    verify() {
      let prev = GENESIS;
      for (const entry of entries) {
        if (entry.prev !== prev || hashOf(entry) !== entry.hash) {
          return { ok: false, count: entries.length, broken_at: entry.seq };
        }
        prev = entry.hash;
      }
      return { ok: true, count: entries.length, head: prev };
    },
    recent(limit = 20) {
      return entries.slice(-limit).reverse();
    },
  };
}
