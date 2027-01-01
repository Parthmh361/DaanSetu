import { DatabaseSync } from 'node:sqlite';
import { existsSync, renameSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { sealPan } from './secure.js';

export const DB_PATH = process.env.DB_PATH || 'daansetu.db';
const VERSION = 6;

function open() {
  const d = new DatabaseSync(DB_PATH);
  const v = d.prepare('PRAGMA user_version').get().user_version;
  const old = d.prepare("SELECT 1 FROM sqlite_master WHERE name = 'intent'").get();
  if (old && v < 2 && DB_PATH !== ':memory:') {
    // v1 held only pilot/test data: keep it aside and start clean.
    d.close();
    for (const s of ['', '-wal', '-shm']) if (existsSync(DB_PATH + s)) renameSync(DB_PATH + s, `${DB_PATH}.v1.bak${s}`);
    console.warn(`Old database moved to ${DB_PATH}.v1.bak`);
    return new DatabaseSync(DB_PATH);
  }
  return d;
}

export const db = open();
const cache = new Map(); // our SQL texts are fixed, so this stays small
const stmt = (sql) => cache.get(sql) ?? cache.set(sql, db.prepare(sql)).get(sql);
export const all = (sql, ...a) => stmt(sql).all(...a);
export const get = (sql, ...a) => stmt(sql).get(...a);
export const run = (sql, ...a) => stmt(sql).run(...a);

const TABLES = `
CREATE TABLE IF NOT EXISTS centre (
  id INTEGER PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  code TEXT UNIQUE,             -- four digits from the NGO's own list; an expense sheet may use it instead of the name
  city TEXT,
  target_paise INTEGER,         -- NULL until the NGO sets a funding target
  children INTEGER,             -- as written on the centre's page on the NGO's website
  source_url TEXT,              -- that page
  read_on TEXT                  -- the day we read it
);
CREATE TABLE IF NOT EXISTS campaign (
  id INTEGER PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  cause TEXT,
  centre_id INTEGER REFERENCES centre(id),
  goal_paise INTEGER,
  cost_paise INTEGER NOT NULL DEFAULT 0,
  starts_on TEXT,
  ends_on TEXT
);
CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY,
  login TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','fundraising','accounts','coordinator')),
  phone TEXT UNIQUE,            -- a coordinator's field updates are accepted only from this WhatsApp number
  centre_id INTEGER REFERENCES centre(id),
  pass_hash TEXT NOT NULL,
  totp_secret TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS session (
  token_hash TEXT PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES staff(id),
  expires_at TEXT NOT NULL
);

-- Phone is not unique: families share one. Merged donors point at the survivor, so a merge can be undone.
CREATE TABLE IF NOT EXISTS donor (
  id INTEGER PRIMARY KEY,
  phone TEXT,
  email TEXT,
  name TEXT,
  city TEXT,
  address TEXT,                 -- the yearly donation form asks for it
  type TEXT NOT NULL DEFAULT 'individual' CHECK (type IN ('individual','corporate')),
  birthday TEXT,                -- only if the donor told us; YYYY-MM-DD, adults only
  member TEXT CHECK (member IN ('general','life')), -- pays a yearly fee before 31 March
  pan_enc TEXT,
  jid TEXT,
  wa_user_id TEXT,              -- WhatsApp may send this instead of a phone number
  anonymous INTEGER NOT NULL DEFAULT 0,
  found_via TEXT,               -- their answer to "How did you find us?"
  opted_out_at TEXT,
  last_inbound_at TEXT,         -- free-form WhatsApp replies are allowed for 24 hours after this
  merged_into INTEGER REFERENCES donor(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One row per "please pay" request. Money stays in integer paise.
CREATE TABLE IF NOT EXISTS intent (
  id INTEGER PRIMARY KEY,
  token TEXT UNIQUE NOT NULL,   -- unguessable; the only key used by public pages
  ref_code TEXT UNIQUE NOT NULL,
  donor_id INTEGER NOT NULL REFERENCES donor(id),
  donor_name TEXT,              -- as given with this donation, never the shared donor record
  donor_pan TEXT,               -- encrypted
  channel TEXT NOT NULL DEFAULT 'web' CHECK (channel IN ('web','whatsapp')),
  rail TEXT NOT NULL DEFAULT 'upi' CHECK (rail IN ('upi','razorpay')),
  link_id TEXT UNIQUE,
  link_url TEXT,
  purpose TEXT,
  centre_id INTEGER REFERENCES centre(id),
  campaign_id INTEGER REFERENCES campaign(id),
  dedication TEXT,
  wants TEXT,                   -- boxes ticked on the web page; they become consent only once the donation is paid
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
  reminded_at TEXT,
  failed_at TEXT,
  paid_at TEXT
);

-- Money facts. 'received' is set only by a verified payment signal or by staff confirming a bank entry.
CREATE TABLE IF NOT EXISTS donation (
  id INTEGER PRIMARY KEY,
  donor_id INTEGER NOT NULL REFERENCES donor(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  refunded_paise INTEGER NOT NULL DEFAULT 0,
  method TEXT NOT NULL CHECK (method IN ('upi','card','netbanking','wallet','bank','cash','cheque','other')),
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','web','razorpay','bank','offline','platform')),
  cause TEXT,
  centre_id INTEGER REFERENCES centre(id),
  campaign_id INTEGER REFERENCES campaign(id),
  dedication TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','received','refunded','void')),
  gateway_id TEXT UNIQUE,       -- payment ID or bank reference: the same payment can never be stored twice
  received_at TEXT,
  payer_name TEXT,              -- who actually paid, when it was not the donor (kept for tax review)
  deposited_by TEXT,            -- staff member who banked the cash
  receipt_no TEXT,
  intent_id INTEGER REFERENCES intent(id),
  confirmed_by TEXT,
  corrects INTEGER REFERENCES donation(id),
  note TEXT,
  view_token TEXT UNIQUE,       -- unguessable address of the page that shows what this donation supported
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- What the centres spent, one row per line of their monthly sheet.
CREATE TABLE IF NOT EXISTS expense (
  id INTEGER PRIMARY KEY,
  row_hash TEXT UNIQUE NOT NULL,
  file TEXT,
  spent_on TEXT NOT NULL,
  centre_id INTEGER REFERENCES centre(id), -- NULL = the central or a zone office
  head TEXT,                    -- budget head, as in the sheet
  item TEXT,                    -- what the sheet says. Staff only: it may hold a name
  label TEXT NOT NULL,          -- what donors read instead, always from our own list
  cause TEXT,                   -- NULL = running costs
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  voucher TEXT,
  status TEXT NOT NULL DEFAULT 'counted' CHECK (status IN ('counted','void')),
  note TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Money a member of staff or a volunteer paid for the NGO and gets back.
CREATE TABLE IF NOT EXISTS bill (
  id INTEGER PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES staff(id),
  centre_id INTEGER REFERENCES centre(id), -- NULL = the office
  file TEXT,                    -- picture of the bill; NULL = no bill, small amounts only
  mime TEXT,
  hash TEXT,
  spent_on TEXT,
  item TEXT,
  amount_paise INTEGER CHECK (amount_paise > 0),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','waiting','approved','refused','paid')),
  reason TEXT,
  decided_by TEXT,
  decided_at TEXT,
  paid_ref TEXT,
  paid_by TEXT,
  paid_at TEXT,
  expense_id INTEGER REFERENCES expense(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Which donation is counted for which expense. Written only by allocate() in ledger.js.
CREATE TABLE IF NOT EXISTS used (
  expense_id INTEGER NOT NULL REFERENCES expense(id),
  donation_id INTEGER NOT NULL REFERENCES donation(id),
  paise INTEGER NOT NULL CHECK (paise > 0),
  PRIMARY KEY (expense_id, donation_id)
) WITHOUT ROWID;

-- Every imported line exactly as it arrived, plus what we decided about it.
CREATE TABLE IF NOT EXISTS raw_import (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('razorpay','bank','offline','platform','sms')),
  file TEXT,
  row_json TEXT NOT NULL,
  row_hash TEXT UNIQUE NOT NULL,
  txn_date TEXT,
  amount_paise INTEGER,
  external_id TEXT,
  name TEXT,
  phone TEXT,
  email TEXT,
  status TEXT NOT NULL CHECK (status IN ('matched','review','duplicate','unidentified','ignored')),
  ask TEXT,                     -- which question staff get while it is open; see cards.js
  payer TEXT,                   -- UPI ID the bank wrote, see payerKey() in imports.js
  likely TEXT,                  -- JSON list of up to 3 donors it could be
  reason TEXT,
  suggest_donor_id INTEGER REFERENCES donor(id),
  suggest_donation_id INTEGER REFERENCES donation(id),
  donation_id INTEGER REFERENCES donation(id),
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Whose UPI ID is it? Staff answer once. A collector is a volunteer who banks collected cash and never becomes the donor of it.
CREATE TABLE IF NOT EXISTS payer (
  key TEXT PRIMARY KEY,
  donor_id INTEGER REFERENCES donor(id),
  collector TEXT,
  learned_by TEXT NOT NULL,
  learned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((donor_id IS NULL) <> (collector IS NULL))
);
-- A payment reference a donor typed or sent as a screenshot. It says who paid; only the bank says that it was paid.
CREATE TABLE IF NOT EXISTS claim (
  utr TEXT NOT NULL,
  donor_id INTEGER NOT NULL REFERENCES donor(id),
  amount_paise INTEGER,
  at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (utr, donor_id)
) WITHOUT ROWID;
-- Money somebody promised: the yearly member fee, a monthly donation, or a date agreed on the phone. At most two messages each, then a call.
CREATE TABLE IF NOT EXISTS due (
  id INTEGER PRIMARY KEY,
  donor_id INTEGER NOT NULL REFERENCES donor(id),
  kind TEXT NOT NULL CHECK (kind IN ('member','monthly','promise')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  due_on TEXT NOT NULL,
  cause TEXT,
  told INTEGER NOT NULL DEFAULT 0,
  told_at TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','stopped')),
  donation_id INTEGER REFERENCES donation(id),
  since TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (donor_id, kind, due_on)
);
-- Companies and grants that could fund the NGO, each with a plain reason and the day to look at it again.
CREATE TABLE IF NOT EXISTS lead (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('donors','partner','news','csr')),
  why TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  source_url TEXT,
  city TEXT,
  deadline TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','won','no')),
  next_on TEXT,
  donor_id INTEGER REFERENCES donor(id),
  csr TEXT,                     -- JSON: what the company's own CSR page says, see csr.js
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Calls for proposals. 'waiting': closed, comes back before the next year's call; 'unfit': read once and not shown.
CREATE TABLE IF NOT EXISTS grant_call (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  giver TEXT NOT NULL,
  who TEXT,                     -- who can apply, in the words of the page
  url TEXT NOT NULL,
  deadline TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','applying','waiting','no','unfit')),
  next_on TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- What staff heard on the phone.
CREATE TABLE IF NOT EXISTS note (
  id INTEGER PRIMARY KEY,
  donor_id INTEGER REFERENCES donor(id),
  lead_id INTEGER REFERENCES lead(id),
  text TEXT NOT NULL,
  by TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((donor_id IS NULL) <> (lead_id IS NULL))
);
-- Questions staff put off.
CREATE TABLE IF NOT EXISTS later (card TEXT PRIMARY KEY, until TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS subscription (
  id INTEGER PRIMARY KEY,
  donor_id INTEGER NOT NULL REFERENCES donor(id),
  amount_paise INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','failed','cancelled')),
  next_charge TEXT
);

-- What happened: read from the NGO's website, or sent by a centre. Only 'confirmed' rows can appear in a donor report.
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY,
  centre_id INTEGER REFERENCES centre(id), -- NULL = the whole organisation
  date TEXT,
  type TEXT,
  child_count INTEGER,
  cause TEXT,
  summary TEXT,
  raw_text TEXT NOT NULL DEFAULT '',
  concern TEXT,                 -- incident or low attendance: staff must clear it before it can be reported
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','confirmed','void')),
  staff_id INTEGER REFERENCES staff(id),
  source_url TEXT,              -- the web page it was copied from, word for word
  source TEXT,                  -- where else it comes from, such as the WhatsApp group of a centre
  confirmed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Posts on the NGO's website that were read. The sentences donors may see are in activity.
CREATE TABLE IF NOT EXISTS web_item (
  id INTEGER PRIMARY KEY,
  url TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  published_on TEXT NOT NULL,
  sentences TEXT NOT NULL,      -- JSON list of the sentences that state a fact
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','used','ignored')),
  decided_by TEXT,
  read_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS media (
  id INTEGER PRIMARY KEY,
  activity_id INTEGER NOT NULL REFERENCES activity(id),
  file TEXT NOT NULL,
  mime TEXT NOT NULL,
  consent TEXT NOT NULL DEFAULT 'unknown' CHECK (consent IN ('unknown','no child shown','recorded','refused')),
  approved INTEGER NOT NULL DEFAULT 0,
  source_url TEXT,              -- where the NGO had published it already; NULL for photos a centre sent
  CHECK (approved = 0 OR consent IN ('no child shown','recorded'))
);
CREATE TABLE IF NOT EXISTS child (
  code TEXT PRIMARY KEY,
  first_name TEXT,              -- stored only with recorded consent
  centre_id INTEGER NOT NULL REFERENCES centre(id)
);
CREATE TABLE IF NOT EXISTS sponsorship (
  id INTEGER PRIMARY KEY,
  donor_id INTEGER NOT NULL REFERENCES donor(id),
  child_code TEXT NOT NULL REFERENCES child(code),
  started_on TEXT NOT NULL,
  ended_on TEXT
);

-- One draft per centre and quarter, per appeal, or per month of "your donation has been used"; code personalises it for each donor.
CREATE TABLE IF NOT EXISTS report (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('story','appeal','used')),
  centre_id INTEGER REFERENCES centre(id),
  cycle TEXT,                   -- quarter (2026-Q4) or, for 'used', month (2026-12)
  segment TEXT,
  cause TEXT,
  sentences TEXT NOT NULL,      -- JSON [{text, sources:[activity id]}]
  facts TEXT NOT NULL,          -- JSON snapshot of the confirmed records the draft was written from
  written_by TEXT NOT NULL,     -- 'AI' or 'template'
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','rejected')),
  decided_by TEXT,
  decided_at TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS message (
  id INTEGER PRIMARY KEY,
  donor_id INTEGER REFERENCES donor(id),
  direction TEXT NOT NULL DEFAULT 'out' CHECK (direction IN ('in','out')),
  category TEXT NOT NULL CHECK (category IN ('chat','receipt','due','update','appeal')),
  body TEXT NOT NULL,
  report_id INTEGER REFERENCES report(id),
  donation_id INTEGER REFERENCES donation(id),
  cycle TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued','paused','sending','sent','delivered','read','failed','skipped','simulated','received')),
  detail TEXT,
  wa_id TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at TEXT
);

-- What goes out by itself: shown to staff first, sent a day after a phone received the preview unless somebody says STOP. See autopilot.js.
CREATE TABLE IF NOT EXISTS outgoing (
  id INTEGER PRIMARY KEY AUTOINCREMENT, -- the number staff type after STOP, so it is never used twice
  key TEXT UNIQUE NOT NULL,     -- the question it answers, see cards.js
  digest TEXT NOT NULL,         -- of the words; other words need a new preview
  text TEXT NOT NULL,
  sample TEXT,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','stopped','running','gone','held')),
  told TEXT NOT NULL DEFAULT '[]', -- WhatsApp ids of the previews
  told_at TEXT,
  seen_at TEXT,                 -- when the first staff phone received it
  gone_at TEXT,
  first_message INTEGER,        -- the messages it made, so a late STOP can still catch those that wait
  last_message INTEGER,
  detail TEXT
);
-- Donors picked by chance who were not asked, so that we can see what asking brings.
CREATE TABLE IF NOT EXISTS unasked (
  report_id INTEGER NOT NULL REFERENCES report(id),
  donor_id INTEGER NOT NULL REFERENCES donor(id),
  at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (report_id, donor_id)
) WITHOUT ROWID;
-- Posts on the NGO's Instagram: written here ('draft' until it is out), or read from there.
CREATE TABLE IF NOT EXISTS post (
  id INTEGER PRIMARY KEY,
  ig_id TEXT UNIQUE,
  caption TEXT NOT NULL,
  source_url TEXT UNIQUE,       -- the news it tells, for a post written here
  media_id INTEGER REFERENCES media(id),
  theme TEXT,
  kind TEXT,                    -- IMAGE, VIDEO or CAROUSEL_ALBUM
  permalink TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft','posting','posted','no')),
  posted_at TEXT,
  likes INTEGER, comments INTEGER, saved INTEGER, reach INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS consent (
  id INTEGER PRIMARY KEY,
  donor_id INTEGER REFERENCES donor(id),
  child_code TEXT REFERENCES child(code),
  purpose TEXT NOT NULL CHECK (purpose IN ('updates','appeals','child name and photo')),
  given_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  withdrawn_at TEXT,
  proof TEXT NOT NULL,
  CHECK ((donor_id IS NULL) <> (child_code IS NULL))
);
CREATE TABLE IF NOT EXISTS score (
  donor_id INTEGER PRIMARY KEY REFERENCES donor(id),
  segment TEXT NOT NULL,
  action TEXT NOT NULL,
  reason TEXT NOT NULL,
  probability REAL,             -- NULL while there is too little history to train a model
  expected_paise INTEGER,
  value_paise INTEGER,
  model_version TEXT,
  scored_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Anything the software must not decide alone.
CREATE TABLE IF NOT EXISTS task (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  donor_id INTEGER REFERENCES donor(id),
  note TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_by TEXT,
  closed_at TEXT
);
-- Verified answers to trust questions. The bot sends these word for word or hands over to staff.
CREATE TABLE IF NOT EXISTS fact (
  id INTEGER PRIMARY KEY,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  source TEXT NOT NULL,
  verified_by TEXT
);
CREATE TABLE IF NOT EXISTS merge_log (
  id INTEGER PRIMARY KEY,
  from_id INTEGER NOT NULL REFERENCES donor(id),
  to_id INTEGER NOT NULL REFERENCES donor(id),
  moved TEXT NOT NULL,          -- JSON list of donor ids repointed by this merge
  by TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  undone_at TEXT
);
CREATE TABLE IF NOT EXISTS chat (key TEXT PRIMARY KEY, state TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);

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
`;

const INDEXES = `
CREATE INDEX IF NOT EXISTS donor_phone ON donor(phone);
CREATE INDEX IF NOT EXISTS donor_email ON donor(email);
CREATE INDEX IF NOT EXISTS donor_wa ON donor(wa_user_id);
CREATE INDEX IF NOT EXISTS donor_merged ON donor(merged_into) WHERE merged_into IS NOT NULL;
-- On the UPI rail the unique paise tag is the matching key, so no two open requests may share it.
CREATE UNIQUE INDEX IF NOT EXISTS intent_open_payable
  ON intent(payable_paise) WHERE rail = 'upi' AND status IN ('created','donor_reported');
CREATE INDEX IF NOT EXISTS intent_payable_created ON intent(payable_paise, created_at);
CREATE INDEX IF NOT EXISTS intent_donor ON intent(donor_id, created_at);
CREATE INDEX IF NOT EXISTS donation_donor ON donation(donor_id, received_at);
CREATE INDEX IF NOT EXISTS donation_received ON donation(received_at) WHERE status = 'received';
CREATE INDEX IF NOT EXISTS donation_pending ON donation(amount_paise) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS donation_intent ON donation(intent_id) WHERE intent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS expense_day ON expense(spent_on);
CREATE INDEX IF NOT EXISTS used_donation ON used(donation_id);
CREATE INDEX IF NOT EXISTS raw_status ON raw_import(status, id);
CREATE INDEX IF NOT EXISTS raw_external ON raw_import(external_id);
CREATE INDEX IF NOT EXISTS raw_payer ON raw_import(payer) WHERE payer IS NOT NULL;
CREATE INDEX IF NOT EXISTS raw_donation ON raw_import(donation_id) WHERE donation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS activity_centre ON activity(centre_id, date);
CREATE INDEX IF NOT EXISTS media_activity ON media(activity_id);
CREATE UNIQUE INDEX IF NOT EXISTS media_source ON media(source_url) WHERE source_url IS NOT NULL;
CREATE INDEX IF NOT EXISTS message_donor ON message(donor_id, id);
CREATE INDEX IF NOT EXISTS message_queue ON message(id) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS message_report ON message(report_id, status);
CREATE INDEX IF NOT EXISTS message_donation ON message(donation_id) WHERE donation_id IS NOT NULL;
-- A donor gets at most one impact report per cycle, however many drafts are approved. One that never went out does not count.
CREATE UNIQUE INDEX IF NOT EXISTS message_one_report ON message(donor_id, cycle) WHERE cycle IS NOT NULL AND status NOT IN ('failed','skipped');
CREATE INDEX IF NOT EXISTS consent_donor ON consent(donor_id, purpose);
CREATE INDEX IF NOT EXISTS score_action ON score(action, value_paise);
CREATE INDEX IF NOT EXISTS task_open ON task(kind, donor_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS subscription_donor ON subscription(donor_id);
CREATE INDEX IF NOT EXISTS due_open ON due(due_on) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS due_donor ON due(donor_id);
CREATE INDEX IF NOT EXISTS note_donor ON note(donor_id);
CREATE INDEX IF NOT EXISTS unasked_donor ON unasked(donor_id, at);
CREATE INDEX IF NOT EXISTS payer_donor ON payer(donor_id);

CREATE TRIGGER IF NOT EXISTS donation_amount_fixed BEFORE UPDATE OF amount_paise ON donation
  BEGIN SELECT RAISE(ABORT, 'Amounts are never edited; add a correction with a reason'); END;
CREATE TRIGGER IF NOT EXISTS donation_kept BEFORE DELETE ON donation
  BEGIN SELECT RAISE(ABORT, 'Donations are never deleted; mark them void with a reason'); END;
CREATE TRIGGER IF NOT EXISTS raw_row_fixed BEFORE UPDATE OF row_json, row_hash, source ON raw_import
  BEGIN SELECT RAISE(ABORT, 'Raw rows are never edited'); END;

-- Totals over all donors read this view: only received donations, net of refunds, merged donors as one.
-- For one donor use donationsOf(): asking the view for a single donor_id reads the whole table.
CREATE VIEW IF NOT EXISTS received_donation AS
  SELECT g.id, coalesce(p.merged_into, p.id) AS donor_id, g.amount_paise - g.refunded_paise AS paise, g.received_at,
    g.method, g.channel, g.cause, g.centre_id, g.campaign_id, g.dedication
  FROM donation g JOIN donor p ON p.id = g.donor_id WHERE g.status = 'received';
`;

const was = get('PRAGMA user_version').user_version, upgrade = was === 2;
if (was > 1 && was < VERSION) {
  const bak = `${DB_PATH}.v${was}.bak`;
  if (!existsSync(bak)) db.exec(`VACUUM INTO '${bak.replace(/'/g, "''")}'`);
  console.log(`Upgrading the database. The old one is kept at ${bak}`);
}
// SQLite keeps only 2 MB in memory by default, which made totals over 30,000 donors five times slower.
db.exec('PRAGMA journal_mode = WAL; PRAGMA cache_size = -64000; PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE');
try {
  if (upgrade) for (const t of ['bank_txn', 'intent', 'donor']) db.exec(`ALTER TABLE ${t} RENAME TO old_${t}`);
  if (was === 3 || was === 4) db.exec('ALTER TABLE donor ADD COLUMN birthday TEXT');
  if (was === 3) db.exec(`ALTER TABLE donor ADD COLUMN address TEXT; ALTER TABLE donor ADD COLUMN member TEXT CHECK (member IN ('general','life'));
    ALTER TABLE raw_import ADD COLUMN ask TEXT; ALTER TABLE raw_import ADD COLUMN payer TEXT; ALTER TABLE raw_import ADD COLUMN likely TEXT; ALTER TABLE activity ADD COLUMN source TEXT; ALTER TABLE message RENAME TO old_message`);
  if (was > 2 && was < 6) db.exec('ALTER TABLE donor ADD COLUMN found_via TEXT; ALTER TABLE media ADD COLUMN source_url TEXT'); // the index below keeps it unique
  if (was === 4 || was === 5) db.exec('ALTER TABLE lead ADD COLUMN csr TEXT');
  db.exec(TABLES);
  if (was === 3) db.exec(`INSERT INTO message(id, donor_id, direction, category, body, report_id, donation_id, cycle, status, detail, wa_id, created_at, sent_at)
      SELECT id, donor_id, direction, category, body, report_id, donation_id, cycle, CASE status WHEN 'held' THEN 'skipped' ELSE status END, detail, wa_id, created_at, sent_at FROM old_message;
    DROP TABLE old_message`);
  if (upgrade) {
    db.exec(`
      INSERT INTO donor(id, phone, email, name, jid, created_at) SELECT id, phone, email, name, jid, created_at FROM old_donor;
      INSERT INTO intent(id, token, ref_code, donor_id, donor_name, channel, purpose, amount_paise, payable_paise, status, reported_utr, utr,
          receipt_no, verified_by, created_at, expires_at, paid_at)
        SELECT id, token, ref_code, donor_id, donor_name, channel, purpose, amount_paise, payable_paise, status, reported_utr, utr,
          receipt_no, verified_by, created_at, expires_at, paid_at FROM old_intent;
      INSERT INTO donation(donor_id, amount_paise, method, channel, cause, status, gateway_id, received_at, receipt_no, intent_id, confirmed_by, created_at)
        SELECT donor_id, payable_paise, 'upi', channel, purpose, 'received', utr, paid_at, receipt_no, id, verified_by, created_at
        FROM old_intent WHERE status = 'paid';
      INSERT INTO raw_import(source, row_json, row_hash, txn_date, amount_paise, external_id, status, reason, donation_id, created_at)
        SELECT CASE source WHEN 'alert' THEN 'sms' ELSE 'bank' END, json_object('narration', narration), raw_hash, txn_date, amount_paise, utr,
          CASE WHEN intent_id IS NULL THEN 'unidentified' ELSE 'matched' END, 'Recorded before the upgrade',
          (SELECT id FROM donation WHERE intent_id = old_bank_txn.intent_id), created_at FROM old_bank_txn;`);
    for (const [from, to, col] of [['old_donor', 'donor', 'pan'], ['old_intent', 'intent', 'donor_pan']])
      for (const r of all(`SELECT id, ${col} AS pan FROM ${from} WHERE ${col} IS NOT NULL`))
        run(`UPDATE ${to} SET ${col === 'pan' ? 'pan_enc' : col} = ? WHERE id = ?`, sealPan(r.pan), r.id);
    db.exec('DROP TABLE old_bank_txn; DROP TABLE old_intent; DROP TABLE old_donor');
  }
  db.exec(INDEXES);
  db.exec(`PRAGMA user_version = ${VERSION}; COMMIT`);
} catch (e) {
  db.exec('ROLLBACK');
  throw e;
}
db.exec('PRAGMA foreign_keys = ON');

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

// One donor's own records plus those merged into theirs; needs the donor id twice.
export const MINE = 'IN (SELECT id FROM donor WHERE id = ? OR merged_into = ?)';
export const rootOf = (id) => get('SELECT coalesce(merged_into, id) AS id FROM donor WHERE id = ?', id)?.id;
export const donationsOf = (donorId, since = '') => all(`SELECT id, amount_paise - refunded_paise AS paise, received_at, cause, centre_id, dedication FROM donation
  WHERE status = 'received' AND donor_id ${MINE} AND received_at > ? ORDER BY received_at, id`, donorId, donorId, since);

export const audit = (actor, action, target, meta) =>
  run('INSERT INTO audit_log(actor, action, target, meta) VALUES (?,?,?,?)', actor, action, target ?? null, meta ? JSON.stringify(meta) : null);

export const addTask = (kind, donorId, note) =>
  get('SELECT id FROM task WHERE kind = ? AND donor_id IS ? AND note = ? AND closed_at IS NULL', kind, donorId ?? null, note)
  ?? run('INSERT INTO task(kind, donor_id, note) VALUES (?,?,?)', kind, donorId ?? null, note);

// Values staff can change on the Settings page. Anything not saved yet uses these defaults.
const DEFAULTS = {
  causes: ['Child Education', 'Skill Development', 'Health & Nutrition', 'Women Empowerment', 'Where needed most'], // as on contribute.upayngo.org
  prices: {                     // examples shown to donors, also from that page
    'Child Education': '₹5,000 pays for one street child’s education for a month', 'Skill Development': '₹8,000 pays for a sewing machine',
    'Health & Nutrition': '₹7,200 pays for one child’s after-school snacks for a year', 'Women Empowerment': '₹2,000 pays for sanitary pads for 10 girls for a year',
  },
  rules: {
    newDays: 90, repeatDonations: 2, lapsedDays: 365, loyalYears: 3, highPercent: 5, overdueTimes: 1.5, firstGapDays: 180,
    askAfterReportDays: 7, appealGapDays: 30,
  },
  largeDonation: 50000,
  ledgerStart: null,            // first day whose donations and expenses are counted; fixed by the first expense sheet
  heads: {},                    // budget head -> cause, where the treasurer disagrees with ledger.js
  remindCentres: false,         // ask coordinators on WhatsApp for updates; off, because reports are made from the expense sheets and the website
  websites: ['https://upayngo.org', 'https://upayngo.wordpress.com'], // WordPress sites the NGO publishes on
  websiteRead: null,            // when they were last read and what came of it
  wishes: {},                   // a donor's own words for a purpose -> the cause staff chose for them
  thankFrom: null,              // the app's first day at the NGO: older payments in an imported file are recorded, but nobody gets a receipt for them again
  memberFee: { general: 1500, life: 2000 }, // rupees a year, from UPAY's financial policy, page 40; asked for from 1 March
  groups: {},                   // WhatsApp group -> { name, centre }: only these are read, and nothing is ever written in them
  autopilot: true,              // reports, requests and posts go out a day after staff saw them, unless somebody says STOP
  paperToAI: false,             // photos of the paper monthly report may go to the AI service; the admin decides
};
export const setting = (key) => {
  const saved = get('SELECT value FROM setting WHERE key = ?', key);
  const v = saved ? JSON.parse(saved.value) : DEFAULTS[key];
  return key === 'rules' ? { ...DEFAULTS.rules, ...v } : v;
};
export const saveSetting = (key, value) =>
  run('INSERT INTO setting(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));

export const DEMO = process.env.DEMO === '1' ? 'Demo: the people and the money here are made up.' : null; // shown on every page and document, so nobody takes it for real figures

// Indian calendar day, whatever the server's timezone.
export const istDay = (at = Date.now()) => new Date(at + 330 * 60000).toISOString().slice(0, 10);

// Daily consistent snapshot next to the DB; keeps the newest 14. Copy the folder off the server.
export function backupNow(keep = 14) {
  if (DB_PATH === ':memory:') return null;
  const dir = join(dirname(DB_PATH), 'backups');
  mkdirSync(dir, { recursive: true });
  const name = basename(DB_PATH, '.db'); // the demo and the real database keep separate backups
  const file = join(dir, `${name}-${new Date().toISOString().slice(0, 10)}.db`);
  if (!existsSync(file)) db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  readdirSync(dir).filter((f) => f.startsWith(name + '-') && /^\d{4}-\d\d-\d\d\.db$/.test(f.slice(name.length + 1))).sort().slice(0, -keep)
    .forEach((f) => unlinkSync(join(dir, f)));
  return file;
}
