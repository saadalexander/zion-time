-- Each person can have a pay plan from their contract: the steps, their rates and the earliest date for each.
ALTER TABLE people ADD COLUMN pay_plan TEXT;
