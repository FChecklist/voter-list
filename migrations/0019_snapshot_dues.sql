-- Eligibility snapshot contract v1 (VL-2): a final list now keeps each person's dues date, so the arrears flag can be worked out for any date later.
-- Additive: two columns with defaults. Nothing existing is changed, and no existing fingerprint changes (the dues date is not part of the publication fingerprint;
-- the snapshot carries its own fingerprint and signature).
--   publication_rows.dues_paid_on  the person's dues date as it stood when the list was published (NULL = none given)
--   publications.dues_recorded     1 when the list was published with dues dates kept; 0 for a list published before this migration (its arrears are then "unknown", never guessed)
ALTER TABLE publication_rows ADD COLUMN dues_paid_on TEXT;
ALTER TABLE publications ADD COLUMN dues_recorded INTEGER NOT NULL DEFAULT 0;
