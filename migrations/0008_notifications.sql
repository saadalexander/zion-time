-- Email notifications. Existing time counts as already notified.
ALTER TABLE entries ADD COLUMN notified INTEGER NOT NULL DEFAULT 1;
ALTER TABLE entries ADD COLUMN logged_at INTEGER;
-- Minutes east of UTC, so emails show each person's own local times.
ALTER TABLE people ADD COLUMN tz_min INTEGER;
-- Emails waiting to go out (deleted once sent, retried if sending fails).
CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, subject TEXT NOT NULL, html TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, claimed_at INTEGER);
-- Invoices staff have submitted, one per pay fortnight.
CREATE TABLE IF NOT EXISTS invoices (person TEXT NOT NULL, start_ms INTEGER NOT NULL, number TEXT NOT NULL, total REAL NOT NULL, sent_at INTEGER NOT NULL, PRIMARY KEY (person, start_ms));
INSERT OR IGNORE INTO settings (key, value) VALUES ('notifyLogged', 'each'), ('notifySubmit', 'on');
