-- TOWNHALL, owner's rule: an email ID is mandatory for every voter. It is how the voter is verified and how every message reaches them.
-- The application already asks for it on every path; these triggers are the second lock, so no path (a new one included) can store or publish a voter without one.
-- Additive only. Rows that exist already are not touched; such a row can still be corrected, removed or erased, but cannot be approved or published until it has an email ID.
CREATE TRIGGER trg_voters_email_insert BEFORE INSERT ON voters
WHEN trim(NEW.email) NOT LIKE '%_@_%._%'
BEGIN SELECT RAISE(ABORT, 'guard_failed:Every voter needs an email address.::end'); END;

CREATE TRIGGER trg_voters_email_update BEFORE UPDATE OF email, status ON voters
WHEN trim(NEW.email) NOT LIKE '%_@_%._%' AND (NEW.email <> OLD.email OR (NEW.status <> OLD.status AND NEW.status IN ('submitted', 'approved')))
BEGIN SELECT RAISE(ABORT, 'guard_failed:Every voter needs an email address.::end'); END;

CREATE TRIGGER trg_publication_rows_email BEFORE INSERT ON publication_rows
WHEN trim(NEW.email) NOT LIKE '%_@_%._%'
BEGIN SELECT RAISE(ABORT, 'guard_failed:Every voter needs an email address before the list is published.::end'); END;
