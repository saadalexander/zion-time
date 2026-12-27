-- Sign-in: the manager's two-step codes (locked), tries counted, and who is signed in (hashed tokens).
CREATE TABLE IF NOT EXISTS auth (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS guesses (key TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, kind TEXT NOT NULL, who TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, seen INTEGER NOT NULL, until INTEGER NOT NULL, agent TEXT NOT NULL DEFAULT '', place TEXT NOT NULL DEFAULT '');
-- Every change to someone's bank or super details: when, who made it and what changed (last 3 digits only).
CREATE TABLE IF NOT EXISTS bank_log (id INTEGER PRIMARY KEY, person TEXT NOT NULL, at INTEGER NOT NULL, changed_by TEXT NOT NULL, what TEXT NOT NULL, first INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS bank_log_person ON bank_log (person, at);
-- When an invoice was first sent (sent_at moves each time it is sent again).
ALTER TABLE invoices ADD COLUMN first_sent INTEGER;
