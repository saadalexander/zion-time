-- Run once: invoice details per person, and who invoices are sent to.
ALTER TABLE people ADD COLUMN invoice_details TEXT;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('invoiceToName', 'Your Business'),
  ('invoiceToEmail', 'you@example.com');
