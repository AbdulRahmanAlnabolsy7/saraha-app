import { createHash, randomBytes, randomUUID } from 'node:crypto';

export const absoluteSessionAge = 8 * 60 * 60_000;
export const idleSessionAge = 30 * 60_000;
const digest = token => createHash('sha256').update(token).digest('hex');

// Tokens never appear in management output. This local demo deliberately invalidates all sessions on restart.
export function ownerSessions(now) {
  const entries = new Map();
  const prune = () => {
    for (const [key,s] of entries) {
      if (now() >= s.started + absoluteSessionAge || now() >= s.seen + idleSessionAge) entries.delete(key);
    }
  };
  const check = (token, touch = true) => {
    if (!token) return null;
    prune();
    const s = entries.get(digest(token));
    if (s && touch) s.seen = now();
    return s ?? null;
  };
  return {
    check,
    open: (replaces) => {
      prune();
      if (replaces) entries.delete(digest(replaces));
      if (entries.size >= 20) return null;
      const token = randomBytes(32).toString('hex');
      entries.set(digest(token),{ id:randomUUID(), started:now(), seen:now() });
      return token;
    },
    close: (token) => { if (token) entries.delete(digest(token)); },
    list: (token) => {
      const current = check(token,false)?.id;
      return [...entries.values()].map(s=>({
        id:s.id, current:s.id===current, startedAt:new Date(s.started).toISOString(), lastActiveAt:new Date(s.seen).toISOString(),
      }));
    },
    revoke: (id,currentId) => {
      prune();
      if (id === currentId) return 'current';
      for (const [key,s] of entries) {
        if (s.id === id) { entries.delete(key); return 'revoked'; }
      }
      return 'missing';
    },
  };
}
