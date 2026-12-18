import { DatabaseSync } from 'node:sqlite';
import { existsSync, renameSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

const DB_PATH = process.env.DB_PATH || 'daansetu.db';
const VERSION = 2;

function open() {
  const d = new DatabaseSync(DB_PATH);
  const v = d.prepare('PRAGMA user_version').get().user_version;
  const old = d.prepare("SELECT 1 FROM sqlite_master WHERE name = 'intent'").get();
  if (old && v < VERSION && DB_PATH !== ':memory:') {
    // v1 held only pilot/test data: keep it aside and start a clean v2 schema.
    d.close();
    for (const s of ['', '-wal', '-shm']) if (existsSync(DB_PATH + s)) renameSync(DB_PATH + s, `${DB_PATH}.v1.bak${s}`);
    console.warn(`Old database moved to ${DB_PATH}.v1.bak`);
    return new DatabaseSync(DB_PATH);
  }
  return d;
}

export const db = open();

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS donor (
  id INTEGER PRIMARY KEY,
  phone TEXT UNIQUE,            -- NULL for anonymous web donors
  email TEXT,
  pan TEXT,
  name TEXT,
  jid TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS donor_email ON donor(email);

-- One row per "please pay" request. Money stays in integer paise.
CREATE TABLE IF NOT EXISTS intent (
  id INTEGER PRIMARY KEY,
  token TEXT UNIQUE NOT NULL,   -- unguessable; the only key used by public pages
  ref_code TEXT UNIQUE NOT NULL,
  donor_id INTEGER NOT NULL REFERENCES donor(id),
  channel TEXT NOT NULL DEFAULT 'web' CHECK (channel IN ('web','whatsapp')),
  purpose TEXT,
  amount_paise INTEGER NOT NULL,
  payable_paise INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'created'
    CHECK (status IN ('created','donor_reported','paid','expired','rejected')),
  reported_utr TEXT,
  utr TEXT,
  receipt_no TEXT UNIQUE,
  verified_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TEXT NOT NULL,
  paid_at TEXT
);
-- The unique paise tag is the matching key, so no two open intents may share it.
CREATE UNIQUE INDEX IF NOT EXISTS intent_open_payable
  ON intent(payable_paise) WHERE status IN ('created','donor_reported');
CREATE INDEX IF NOT EXISTS intent_payable_created ON intent(payable_paise, created_at);
CREATE INDEX IF NOT EXISTS intent_donor ON intent(donor_id, created_at);

-- Credits seen from bank SMS alerts or statement imports; raw_hash makes re-imports idempotent.
CREATE TABLE IF NOT EXISTS bank_txn (
  id INTEGER PRIMARY KEY,
  raw_hash TEXT UNIQUE NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('statement','alert')),
  txn_date TEXT,
  amount_paise INTEGER NOT NULL,
  narration TEXT,
  utr TEXT,
  intent_id INTEGER REFERENCES intent(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Bank SMS that looked like a credit but could not be parsed (format change). Never OTPs.
CREATE TABLE IF NOT EXISTS sms_unparsed (
  id INTEGER PRIMARY KEY,
  sender TEXT,
  message TEXT NOT NULL,
  received_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Gap-free receipt serial per financial year.
CREATE TABLE IF NOT EXISTS receipt_seq (fy TEXT PRIMARY KEY, last INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  meta TEXT,
  at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

PRAGMA user_version = ${VERSION};
`);

// Receipts use the details given with that donation, never the shared donor record (which may hold someone else's PAN).
if (!db.prepare("SELECT 1 FROM pragma_table_info('intent') WHERE name = 'donor_pan'").get()) {
  db.exec(`ALTER TABLE intent ADD COLUMN donor_name TEXT;
    ALTER TABLE intent ADD COLUMN donor_pan TEXT;
    UPDATE intent SET donor_name = (SELECT name FROM donor WHERE id = donor_id), donor_pan = (SELECT pan FROM donor WHERE id = donor_id);`);
}

export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export const audit = (actor, action, target, meta) =>
  db.prepare('INSERT INTO audit_log(actor, action, target, meta) VALUES (?,?,?,?)')
    .run(actor, action, target ?? null, meta ? JSON.stringify(meta) : null);

// Daily consistent snapshot next to the DB; keeps the newest 14. Copy the folder off the server.
export function backupNow(keep = 14) {
  if (DB_PATH === ':memory:') return null;
  const dir = join(dirname(DB_PATH), 'backups');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `daansetu-${new Date().toISOString().slice(0, 10)}.db`);
  if (!existsSync(file)) db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  readdirSync(dir).filter((f) => /^daansetu-\d{4}-\d\d-\d\d\.db$/.test(f)).sort().slice(0, -keep)
    .forEach((f) => unlinkSync(join(dir, f)));
  return file;
}
