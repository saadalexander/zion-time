-- Per-person activities: owner NULL = shared with everyone, otherwise that person's own activity.
ALTER TABLE categories ADD COLUMN owner TEXT;
-- Shared activities a person has hidden from their own list.
CREATE TABLE IF NOT EXISTS hidden_categories (person TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (person, name));
