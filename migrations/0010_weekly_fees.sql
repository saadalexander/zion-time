-- An activity can pay a fixed amount for each week it is worked (for example a coaching client), instead of the hourly rate.
ALTER TABLE categories ADD COLUMN fee_week REAL;            -- amount per week; NULL = paid at the person's hourly rate
ALTER TABLE categories ADD COLUMN fee_from TEXT;            -- first week the fee applies (a Monday, YYYY-MM-DD)
ALTER TABLE categories ADD COLUMN fee_super INTEGER NOT NULL DEFAULT 1; -- 1 = super is paid on the fee
