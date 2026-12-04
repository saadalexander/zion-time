-- Run once on an existing database: lets managers remove people and manage activities.
ALTER TABLE people ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS categories (
  name TEXT PRIMARY KEY,
  color TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO categories (name, color, sort) VALUES
  ('Client coaching call', '#0ea5e9', 1),
  ('Group class / workshop', '#8b5cf6', 2),
  ('Lesson & content prep', '#f59e0b', 3),
  ('Community (Circle) engagement', '#10b981', 4),
  ('Client follow-up & messages', '#ec4899', 5),
  ('Research & learning', '#6366f1', 6),
  ('Admin & meetings', '#64748b', 7);
