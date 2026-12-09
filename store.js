import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID, randomBytes } from 'node:crypto';

const keyHash = (key) => createHash('sha256').update(key).digest('hex');
const replayAge = 24 * 60 * 60 * 1000;
const asMessage = ({ reported, archived, ...row }) => ({
  ...row, reported: Boolean(reported), archived: Boolean(archived)
});

// Bindings, not string concatenation, carry visitor and owner input into SQL.
export function openStore(path, now) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;');
  const atomic = (work) => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = work(); db.exec('COMMIT'); return result; }
    catch (err) { db.exec('ROLLBACK'); throw err; }
  };
  try {
    atomic(() => {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      if (version > 4) throw new Error('Database was created by a newer app version.');
      db.exec(`
        CREATE TABLE IF NOT EXISTS reception (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          open INTEGER NOT NULL CHECK (open IN (0, 1))
        ) STRICT;
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT NOT NULL UNIQUE, text TEXT NOT NULL, createdAt TEXT NOT NULL,
          reported INTEGER NOT NULL DEFAULT 0 CHECK (reported IN (0, 1)),
          archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))
        ) STRICT;
      `);
      if (version < 3) {
        db.exec(`
          ALTER TABLE messages ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0);
          CREATE INDEX inbox_order ON messages (createdAt DESC, id DESC);
          CREATE TABLE submission_keys (
            digest TEXT PRIMARY KEY NOT NULL,
            message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
            expires INTEGER NOT NULL
          ) STRICT;
          CREATE INDEX submission_expiry ON submission_keys (expires);
          CREATE TABLE audit_events (
            seq INTEGER PRIMARY KEY, action TEXT NOT NULL, messageId TEXT,
            revision INTEGER, createdAt TEXT NOT NULL
          ) STRICT;
          PRAGMA user_version = 3;
        `);
      }
      if (version < 4) {
        db.exec(`
          ALTER TABLE reception ADD COLUMN linkOnly INTEGER NOT NULL DEFAULT 0 CHECK (linkOnly IN (0,1));
          ALTER TABLE messages ADD COLUMN category TEXT NOT NULL DEFAULT 'general'
            CHECK (category IN ('general','suggestion','question','concern','praise'));
          ALTER TABLE messages ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'
            CHECK (priority IN ('normal','high'));
          ALTER TABLE messages ADD COLUMN privateNote TEXT NOT NULL DEFAULT ''
            CHECK (length(privateNote) <= 240);
          CREATE TABLE collection_links (
            id TEXT PRIMARY KEY NOT NULL, digest TEXT UNIQUE NOT NULL,
            label TEXT NOT NULL, expires INTEGER NOT NULL, capacity INTEGER NOT NULL,
            used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0 AND used <= capacity),
            revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0,1))
          ) STRICT;
          PRAGMA user_version = 4;
        `);
      }
      if (db.prepare('INSERT OR IGNORE INTO reception (id, open) VALUES (1, 1)').run().changes) {
        db.prepare('INSERT INTO messages (id, text, createdAt) VALUES (?, ?, ?)')
          .run(randomUUID(), 'Your study group notes helped me understand the assignment. Thanks!', new Date(now()).toISOString());
      }
    });
  } catch (err) { db.close(); throw err; }

  const getOpen = db.prepare('SELECT open FROM reception WHERE id = 1');
  const getPolicy = db.prepare('SELECT linkOnly FROM reception WHERE id = 1');
  const setPolicy = db.prepare('UPDATE reception SET linkOnly = ? WHERE id = 1');
  const insertLink = db.prepare('INSERT INTO collection_links (id,digest,label,expires,capacity) VALUES (?,?,?,?,?)');
  const listLinks = db.prepare('SELECT id,label,expires,capacity,used,revoked FROM collection_links ORDER BY rowid DESC');
  const findLink = db.prepare('SELECT id,expires,capacity,used,revoked FROM collection_links WHERE digest = ?');
  const consumeLink = db.prepare('UPDATE collection_links SET used = used + 1 WHERE id = ?');
  const revokeLink = db.prepare('UPDATE collection_links SET revoked = 1 WHERE id = ? AND revoked = 0');
  const purgeLinks = db.prepare('DELETE FROM collection_links WHERE expires <= ?');
  const selectFields = 'id, text, createdAt, reported, archived, revision, category, priority, privateNote';
  const updateOpen = db.prepare('UPDATE reception SET open = ? WHERE id = 1');
  const list = db.prepare(`SELECT ${selectFields} FROM messages ORDER BY rowid DESC`);
  const find = db.prepare(`SELECT ${selectFields} FROM messages WHERE id = ?`);
  const write = db.prepare('INSERT INTO messages (id, text, createdAt) VALUES (?, ?, ?)');
  const lookupKey = db.prepare('SELECT message_id FROM submission_keys WHERE digest = ?');
  const rememberKey = db.prepare('INSERT INTO submission_keys VALUES (?, ?, ?)');
  const expireKeys = db.prepare('DELETE FROM submission_keys WHERE expires <= ?');
  const countKeys = db.prepare('SELECT count(*) AS count FROM submission_keys');
  const countMessages = db.prepare('SELECT count(*) AS count FROM messages');
  const setReported = db.prepare('UPDATE messages SET reported = ?, revision = revision + 1 WHERE id = ?');
  const setArchived = db.prepare('UPDATE messages SET archived = ?, revision = revision + 1 WHERE id = ?');
  const saveTriage = db.prepare('UPDATE messages SET category = ?, priority = ?, privateNote = ?, revision = revision + 1 WHERE id = ?');
  const remove = db.prepare('DELETE FROM messages WHERE id = ?');
  const clear = db.prepare('DELETE FROM messages');
  const addAudit = db.prepare('INSERT INTO audit_events (action, messageId, revision, createdAt) VALUES (?, ?, ?, ?)');
  const trimAudit = db.prepare('DELETE FROM audit_events WHERE seq <= (SELECT max(seq) - 500 FROM audit_events)');
  const auditTail = db.prepare('SELECT seq, action, messageId, revision, createdAt FROM audit_events ORDER BY seq DESC LIMIT ?');
  const counts = db.prepare(`SELECT
    count(*) FILTER (WHERE archived = 0) AS active,
    count(*) FILTER (WHERE archived = 0 AND reported = 1) AS flagged,
    count(*) FILTER (WHERE archived = 1) AS archived,
    count(*) FILTER (WHERE archived = 0 AND priority = 'high') AS priority
    FROM messages`);
  const filters = {
    active: 'archived = 0',
    flagged: 'archived = 0 AND reported = 1',
    archived: 'archived = 1',
    priority: "archived = 0 AND priority = 'high'",
  };
  const pages = Object.fromEntries(Object.entries(filters).map(([view, sql]) => [view, db.prepare(
    `SELECT ${selectFields} FROM messages
      WHERE (${sql}) AND (? = '' OR instr(lower(text), lower(?)) > 0)
        AND (? = '' OR (createdAt, id) < (?, ?))
      ORDER BY createdAt DESC, id DESC LIMIT ?`
  )]));
  const audit = (action, messageId = null, revision = null) => {
    addAudit.run(action, messageId, revision, new Date(now()).toISOString());
    trimAudit.run();
  };
  const isOpen = () => Boolean(getOpen.get().open);
  return {
    isOpen,
    setOpen: (open) => atomic(() => {
      if (isOpen() !== open) {
        updateOpen.run(Number(open));
        audit(open ? 'reception.resumed' : 'reception.paused');
      }
    }),
    messages: () => list.all().map(asMessage),
    stats: () => ({ ...counts.get(), open: isOpen() }),
    history: (limit) => auditTail.all(limit),
    page: ({ view, q, limit, after }) => pages[view]
      .all(q, q, after?.createdAt ?? '', after?.createdAt ?? '', after?.id ?? '', limit + 1)
      .map(asMessage),
    linkOnly: () => Boolean(getPolicy.get().linkOnly),
    changePolicy: (enabled) => atomic(() => {
      if (Boolean(getPolicy.get().linkOnly) !== enabled) {
        setPolicy.run(Number(enabled));
        audit(enabled ? 'access.link_only' : 'access.public');
      }
    }),
    linkOpen: (token) => {
      const link = token ? findLink.get(keyHash(token)) : null;
      return isOpen() && (token ? Boolean(link && !link.revoked && link.expires > now() && link.used < link.capacity)
        : !getPolicy.get().linkOnly);
    },
    links: () => listLinks.all().map(row => ({...row, revoked:Boolean(row.revoked), expired:row.expires <= now()})),
    createLink: ({label,minutes,capacity}) => atomic(() => {
      purgeLinks.run(now());
      if (listLinks.all().length >= 50) return null;
      const id = randomUUID(), token = randomBytes(24).toString('base64url'), expires = now()+minutes*60_000;
      insertLink.run(id,keyHash(token),label,expires,capacity);
      audit('link.created');
      return {id,token,expires};
    }),
    revoke: (id) => atomic(() => {
      if (!revokeLink.run(id).changes) return false;
      audit('link.revoked');
      return true;
    }),
    submit: (text, key, allowNew, token) => atomic(() => {
      const time = now();
      expireKeys.run(time);
      const digest = key ? keyHash(token ? token + ':' + key : key) : null;
      const previous = digest ? lookupKey.get(digest) : null;
      if (previous) {
        if (!previous.message_id) return 'gone';
        return find.get(previous.message_id)?.text === text ? 'replayed' : 'conflict';
      }
      if (!allowNew()) return 'limited';
      if (!isOpen()) return 'paused';
      if (!token && getPolicy.get().linkOnly) return 'unavailable';
      const link = token ? findLink.get(keyHash(token)) : null;
      if (token && (!link || link.revoked || link.expires <= time || link.used >= link.capacity)) return 'unavailable';
      if (countMessages.get().count >= 200) return 'full';
      if (digest && countKeys.get().count >= 1000) return 'limited';
      const id = randomUUID();
      write.run(id, text, new Date(time).toISOString());
      if (digest) rememberKey.run(digest, id, time + replayAge);
      if (link) consumeLink.run(link.id);
      audit('message.received', id, 1);
      return 'created';
    }),
    mutate: (id, action, expected, changes) => atomic(() => {
      const message = find.get(id);
      if (!message) return { status: 'missing' };
      if (message.revision !== expected) return { status:'stale', revision:message.revision };
      const next = message.revision + 1;
      if (action === 'delete') {
        if (!message.archived) return { status:'active' };
        remove.run(id);
      } else if (action === 'triage') {
        if (message.archived) return { status:'archived' };
        const {category, priority, privateNote} = changes;
        if (message.category === category && message.priority === priority && message.privateNote === privateNote) {
          return {status:'unchanged',revision:expected};
        }
        saveTriage.run(category,priority,privateNote,id);
      } else if (action === 'report' || action === 'unreport') {
        const value = Number(action === 'report');
        if (message.archived) return { status:'archived' };
        if (message.reported === value) return {status:'unchanged',revision:expected};
        setReported.run(value,id);
      } else {
        const value = Number(action === 'archive');
        if (message.archived === value) return {status:'unchanged',revision:expected};
        setArchived.run(value,id);
      }
      audit('message.' + action, id, next);
      return { status:'updated', revision:next };
    }),
    clear: () => atomic(() => {
      if (clear.run().changes) audit('inbox.cleared');
    }),
    close: () => db.close(),
  };
}
