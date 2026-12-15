-- Staff email addresses, so staff can be told when their week is approved or sent back.
ALTER TABLE people ADD COLUMN email TEXT;
ALTER TABLE outbox ADD COLUMN to_addr TEXT; -- NULL = the manager
INSERT OR IGNORE INTO settings (key, value) VALUES ('notifyStaff', 'on');
