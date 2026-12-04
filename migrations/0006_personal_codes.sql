-- Personal passcodes: each staff member signs in as themselves.
ALTER TABLE people ADD COLUMN passcode_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS people_passcode ON people (passcode_hash);
