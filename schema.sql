-- ZION Time database (Cloudflare D1)
CREATE TABLE IF NOT EXISTS people (
  name TEXT PRIMARY KEY,
  rate REAL,          -- hourly pay
  super REAL,         -- superannuation % on top of pay
  goal REAL,          -- daily hours goal
  archived INTEGER NOT NULL DEFAULT 0, -- removed but history kept
  invoice_details TEXT,                -- ABN, address, bank details shown on invoices
  email TEXT,                          -- for approval emails to this person
  tz_min INTEGER,                      -- minutes east of UTC, for times in emails
  passcode_hash TEXT,                  -- personal sign-in code (hashed)
  pay_plan TEXT                        -- JSON: the steps and earliest dates for pay rises, from their contract
);
CREATE UNIQUE INDEX IF NOT EXISTS people_passcode ON people (passcode_hash);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT OR IGNORE INTO settings (key, value) VALUES ('invoiceToName', 'Your Business'), ('invoiceToEmail', 'you@example.com'), ('payStart', '2026-11-23');
CREATE TABLE IF NOT EXISTS entries (
  id TEXT PRIMARY KEY,
  person TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  start_ms INTEGER NOT NULL,
  end_ms INTEGER,           -- NULL while the timer is running
  notified INTEGER NOT NULL DEFAULT 1, -- 0 = the manager hasn't been emailed about it yet
  logged_at INTEGER         -- when it was last saved
);
CREATE INDEX IF NOT EXISTS entries_person_start ON entries (person, start_ms);
CREATE INDEX IF NOT EXISTS entries_start ON entries (start_ms);
CREATE TABLE IF NOT EXISTS weeks (
  person TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  status TEXT NOT NULL,     -- open | submitted | approved
  at INTEGER NOT NULL,
  PRIMARY KEY (person, start_ms)
);
CREATE TABLE IF NOT EXISTS categories (   -- activities staff pick from
  name TEXT PRIMARY KEY,
  color TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,    -- removed but history kept
  owner TEXT,                             -- NULL = everyone; otherwise this person's own activity
  fee_week REAL,                          -- a fixed amount per week worked, instead of the hourly rate
  fee_from TEXT,                          -- first week (Monday, YYYY-MM-DD) the fee applies
  fee_super INTEGER NOT NULL DEFAULT 1    -- 1 = super is paid on the fee
);
CREATE TABLE IF NOT EXISTS hidden_categories (person TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (person, name)); -- shared activities hidden from someone's list
INSERT OR IGNORE INTO categories (name, color, sort) VALUES
  ('Client coaching call', '#0ea5e9', 1),
  ('Group class / workshop', '#8b5cf6', 2),
  ('Lesson & content prep', '#f59e0b', 3),
  ('Community (Circle) engagement', '#10b981', 4),
  ('Client follow-up & messages', '#ec4899', 5),
  ('Research & learning', '#6366f1', 6),
  ('Admin & meetings', '#64748b', 7);
INSERT OR IGNORE INTO people (name) VALUES ('Health Educator');
-- Emails waiting to go out (deleted once sent, retried if sending fails).
CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, subject TEXT NOT NULL, html TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, claimed_at INTEGER, to_addr TEXT);
-- Invoices staff have submitted, one per pay fortnight.
CREATE TABLE IF NOT EXISTS invoices (person TEXT NOT NULL, start_ms INTEGER NOT NULL, number TEXT NOT NULL, total REAL NOT NULL, sent_at INTEGER NOT NULL, first_sent INTEGER, PRIMARY KEY (person, start_ms));
INSERT OR IGNORE INTO settings (key, value) VALUES ('notifyLogged', 'each'), ('notifySubmit', 'on'), ('notifyStaff', 'on');
-- Sign-in: the manager's two-step codes (locked), tries counted, and who is signed in (hashed tokens).
CREATE TABLE IF NOT EXISTS auth (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS guesses (key TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, kind TEXT NOT NULL, who TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, seen INTEGER NOT NULL, until INTEGER NOT NULL, agent TEXT NOT NULL DEFAULT '', place TEXT NOT NULL DEFAULT '');
-- Every change to someone's bank or super details: when, who made it and what changed (last 3 digits only).
CREATE TABLE IF NOT EXISTS bank_log (id INTEGER PRIMARY KEY, person TEXT NOT NULL, at INTEGER NOT NULL, changed_by TEXT NOT NULL, what TEXT NOT NULL, first INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS bank_log_person ON bank_log (person, at);
