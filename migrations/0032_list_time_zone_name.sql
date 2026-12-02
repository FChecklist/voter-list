-- 0.27.0: a list may have a time zone NAME (for example America/Chicago), so daylight saving is followed.
-- Additive only: one new nullable column. Nothing is changed or removed: an older list keeps tz_offset_min exactly as saved and has NULL here.
-- Apply this before the code is deployed (the code reads and writes tz_name).
ALTER TABLE societies ADD COLUMN tz_name TEXT CHECK (tz_name IS NULL OR length(tz_name) BETWEEN 3 AND 64);
