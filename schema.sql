-- ZION Time database (Cloudflare D1)
CREATE TABLE IF NOT EXISTS people (
  name TEXT PRIMARY KEY,
  rate REAL,          -- hourly pay
  super REAL,         -- superannuation % on top of pay
  goal REAL,          -- daily hours goal
  archived INTEGER NOT NULL DEFAULT 0, -- removed but history kept
  invoice_details TEXT,                -- ABN, address, bank details shown on invoices
  passcode_hash TEXT                   -- personal sign-in code (hashed)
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
  end_ms INTEGER            -- NULL while the timer is running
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
  owner TEXT                              -- NULL = everyone; otherwise this person's own activity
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
