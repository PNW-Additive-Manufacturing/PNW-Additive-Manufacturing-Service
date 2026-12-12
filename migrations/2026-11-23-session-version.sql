-- F8: sessions can be ended.
-- APPLY THIS TO THE LIVE DATABASE BEFORE DEPLOYING THE COMMIT THAT ADDS IT.
-- The new code reads this column on every request; without it every page fails.
-- Safe to run more than once. Existing tokens stay valid (they count as version 0).
ALTER TABLE Account ADD COLUMN IF NOT EXISTS SessionVersion INT NOT NULL DEFAULT 0;
