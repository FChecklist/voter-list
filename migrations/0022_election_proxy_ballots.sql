-- Elections, EL-3: proxy ballots. Dark with the rest of Elections (nothing answers unless ELECTIONS_ENABLED is "1").
-- Apply this before the code is deployed (the code reads the new table). Additive only: one table, its locks. No existing table, ballot, receipt or signed list changes.
--
-- A person who holds an approved proxy (the proxy register, 0020) may cast one separate ballot set for each person they act for.
-- The REGISTER side learns two things: that the represented person is now spoken for (so they cannot vote too), and the day. It is the twin of el_voted.
-- The BALLOT side is untouched: a proxy vote puts the same kind of sealed, unnamed, untimed ballots in the same box (el_ballots) and one hash in el_receipts.
-- Nothing in the ballot tables says which ballot was cast for a principal or by a holder, and no ballot column was added. Proxy ballots are told apart from the others by nobody;
-- the only separate figure is the number of rows of this table, and the report shows it only when it is 5 or more.
--
-- What the database keeps itself, whatever the code does:
--   * one use per represented person per election (primary key), and one use per proxy (unique index)
--   * a person is either voted for by the proxy holder or votes (online or on paper), never both: each side refuses the other, inside the same batch, so two requests at once cannot both win
--   * append-only, and nothing is added to a cancelled election
PRAGMA foreign_keys = ON;

CREATE TABLE el_proxy_voted (
  election_id TEXT NOT NULL REFERENCES el_elections(id),
  roll_row_id INTEGER NOT NULL,                                                      -- the person who was represented (a line of the final voter list)
  proxy_id    TEXT NOT NULL,                                                         -- the proxy of the register that was used
  by_pid      TEXT NOT NULL,                                                         -- private code of the holder, never an e-mail ID
  voted_at    TEXT NOT NULL CHECK (voted_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'), -- the calendar day only, as in the register: never the hour
  PRIMARY KEY (election_id, roll_row_id)
) WITHOUT ROWID;
CREATE UNIQUE INDEX idx_el_proxy_voted_proxy ON el_proxy_voted(election_id, proxy_id);

CREATE TRIGGER trg_el_proxy_voted_no_update BEFORE UPDATE ON el_proxy_voted BEGIN SELECT RAISE(ABORT, 'the register is append-only'); END;
CREATE TRIGGER trg_el_proxy_voted_no_delete BEFORE DELETE ON el_proxy_voted
WHEN (SELECT s.erased_at FROM societies s JOIN el_elections e ON e.society_id = s.id WHERE e.id = OLD.election_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'the register is append-only'); END;
CREATE TRIGGER trg_el_cancelled_no_proxy_voted BEFORE INSERT ON el_proxy_voted WHEN (SELECT cancelled_at FROM el_elections WHERE id = NEW.election_id) IS NOT NULL BEGIN SELECT RAISE(ABORT, 'guard_failed:This election was cancelled.::end'); END;

-- one person, one vote: the proxy holder's vote and the person's own vote exclude each other
CREATE TRIGGER trg_el_proxy_voted_not_after_own BEFORE INSERT ON el_proxy_voted
WHEN EXISTS (SELECT 1 FROM el_voted v WHERE v.election_id = NEW.election_id AND v.roll_row_id = NEW.roll_row_id)
BEGIN SELECT RAISE(ABORT, 'guard_failed:The person this proxy is for has already voted, so the proxy cannot be used.::end'); END;
CREATE TRIGGER trg_el_voted_not_after_proxy BEFORE INSERT ON el_voted
WHEN EXISTS (SELECT 1 FROM el_proxy_voted p WHERE p.election_id = NEW.election_id AND p.roll_row_id = NEW.roll_row_id)
BEGIN SELECT RAISE(ABORT, 'guard_failed:This voter has already been represented: the proxy holder voted for them, and that vote is secret and cannot be taken back.::end'); END;
