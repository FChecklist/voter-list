-- Meetings, MT-8 (first slice): the result of a meeting is signed by named persons, each with their own e-mail link and 6-digit code (n of m), or declined with a reason.
-- Dark with the rest of Meetings (nothing answers unless MEETINGS_ENABLED is "1"). Additive only: four new tables for signing, one small table for the result version, and triggers; no existing table or column changes.
-- Apply this before the code is deployed. Until it is applied nothing about signing is read or written, and the older Meetings features and the erasing of a list go on working.
-- This is an e-mail code confirmation. Whether it counts as a legal signature is to be verified with a local lawyer.
--
-- The tables follow the SignoffStore of the vendored signoff library (src/vendor/signoff). The store rules live in the database as well as in the code:
--   * one request per meeting is live at a time; a request that already has signatures is never replaced while its result is unchanged
--   * a link (invitation) is claimed once; an attempt is counted by one conditional UPDATE before the code is checked and never given back
--   * a row (a signature or a decline) cannot be written unless the link was claimed, never after the request is FINAL, and never above the threshold
--   * a signature (and so FINAL) is written only while the result is exactly as it was when the request was made: every table that feeds the fingerprint bumps a version counter (mtg_result_versions), and the row insert is refused if the counter moved
--   * once a request is FINAL nothing about the result (motions, results, votes, agenda items) can be added or changed, and the request itself is frozen
-- Everything can be removed only when the list itself has been erased (the erase batch sets societies.erased_at first).

-- The version of the result of a meeting: a counter bumped by triggers on every table and column that feeds the fingerprint of the result (src/meeting-signing.ts resultOf):
--   mtg_meetings: number, title, meeting_type, starts_at (id and society are fixed)
--   mtg_motions:  every insert, update and delete (number, text, majority, status, withdrawn_reason, amends_motion_id, id)
--   mtg_results:  every insert, update and delete (all the columns of a result)
-- No other table is an input of the fingerprint: votes, cast ballots and agenda items reach it only through a stored result or motion. A missing row means version 0.
CREATE TABLE mtg_result_versions (
  meeting_id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL,
  v          INTEGER NOT NULL CHECK (v >= 0)
);
CREATE TRIGGER trg_mtg_rv_meetings_upd AFTER UPDATE ON mtg_meetings WHEN NEW.number <> OLD.number OR NEW.title <> OLD.title OR NEW.meeting_type <> OLD.meeting_type OR NEW.starts_at <> OLD.starts_at OR NEW.id <> OLD.id
BEGIN INSERT INTO mtg_result_versions (meeting_id, society_id, v) VALUES (NEW.id, NEW.society_id, 1) ON CONFLICT (meeting_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_mtg_rv_motions_ins AFTER INSERT ON mtg_motions
BEGIN INSERT INTO mtg_result_versions (meeting_id, society_id, v) VALUES (NEW.meeting_id, NEW.society_id, 1) ON CONFLICT (meeting_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_mtg_rv_motions_upd AFTER UPDATE ON mtg_motions
BEGIN INSERT INTO mtg_result_versions (meeting_id, society_id, v) VALUES (NEW.meeting_id, NEW.society_id, 1) ON CONFLICT (meeting_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_mtg_rv_motions_del AFTER DELETE ON mtg_motions
BEGIN INSERT INTO mtg_result_versions (meeting_id, society_id, v) VALUES (OLD.meeting_id, OLD.society_id, 1) ON CONFLICT (meeting_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_mtg_rv_results_ins AFTER INSERT ON mtg_results
BEGIN INSERT INTO mtg_result_versions (meeting_id, society_id, v) VALUES (NEW.meeting_id, NEW.society_id, 1) ON CONFLICT (meeting_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_mtg_rv_results_upd AFTER UPDATE ON mtg_results
BEGIN INSERT INTO mtg_result_versions (meeting_id, society_id, v) VALUES (NEW.meeting_id, NEW.society_id, 1) ON CONFLICT (meeting_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_mtg_rv_results_del AFTER DELETE ON mtg_results
BEGIN INSERT INTO mtg_result_versions (meeting_id, society_id, v) VALUES (OLD.meeting_id, OLD.society_id, 1) ON CONFLICT (meeting_id) DO UPDATE SET v = v + 1; END;

CREATE TABLE mtg_sign_requests (
  id           TEXT PRIMARY KEY,
  society_id   TEXT NOT NULL,
  meeting_id   TEXT NOT NULL,
  title        TEXT NOT NULL CHECK (length(title) BETWEEN 2 AND 200),
  fingerprint  TEXT NOT NULL CHECK (length(fingerprint) = 64),                   -- sha256 of the result of the meeting at the time of asking
  result_version INTEGER NOT NULL CHECK (result_version >= 0),                   -- mtg_result_versions.v read BEFORE the fingerprint was made; a signature is accepted only while it is still the same
  threshold    INTEGER NOT NULL CHECK (threshold >= 1),                          -- N
  signer_count INTEGER NOT NULL CHECK (signer_count >= 1 AND signer_count <= 10 AND threshold <= signer_count),   -- M
  deadline_at  INTEGER NOT NULL,                                                 -- UTC ms; every link ends here
  status       TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'FINAL')),
  head_hash    TEXT NOT NULL,                                                    -- hash of the newest row of the chain (or the genesis hash)
  row_count    INTEGER NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  created_by   TEXT NOT NULL,                                                    -- private code, never an e-mail ID
  created_at   INTEGER NOT NULL,
  superseded_at INTEGER,                                                         -- set when the result changed (or the links were sent again) before any answer
  UNIQUE (society_id, id),
  FOREIGN KEY (society_id, meeting_id) REFERENCES mtg_meetings(society_id, id)
);
CREATE UNIQUE INDEX uq_mtg_sign_requests_live ON mtg_sign_requests (meeting_id) WHERE superseded_at IS NULL;

CREATE TABLE mtg_sign_invitations (
  token_hash   TEXT PRIMARY KEY,                                                 -- sha256 of the link token; the token itself is never stored
  request_id   TEXT NOT NULL REFERENCES mtg_sign_requests(id),
  society_id   TEXT NOT NULL,
  seq          INTEGER NOT NULL CHECK (seq >= 1),                                -- 1..M, the order the Organizer wrote them (shown as "Signer 1", never as an e-mail ID)
  person       TEXT NOT NULL,                                                    -- the e-mail ID the link was made for (personal data; erased with the list)
  code_salt    TEXT NOT NULL,
  code_hash    TEXT NOT NULL,                                                    -- scrypt of the 6-digit code with its own salt; the code is never stored
  expires_at   INTEGER NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL CHECK (max_attempts BETWEEN 1 AND 10),
  state        TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'used', 'declined', 'locked')),
  CHECK (attempts >= 0 AND attempts <= max_attempts),
  UNIQUE (request_id, person),
  UNIQUE (request_id, seq)
);

CREATE TABLE mtg_sign_rows (
  request_id   TEXT NOT NULL REFERENCES mtg_sign_requests(id),
  society_id   TEXT NOT NULL,
  seq          INTEGER NOT NULL CHECK (seq >= 0),
  action       TEXT NOT NULL CHECK (action IN ('sign', 'decline')),
  person       TEXT NOT NULL,
  at           TEXT NOT NULL,                                                    -- ISO time, as the library writes it into the chain
  doc_fingerprint TEXT NOT NULL CHECK (length(doc_fingerprint) = 64),
  code_proof   TEXT NOT NULL,
  prev_hash    TEXT NOT NULL,
  hash         TEXT NOT NULL,
  PRIMARY KEY (request_id, seq),
  UNIQUE (request_id, person)
);

-- the reason of a decline (the library's row does not carry one); a decline cannot be written without it
CREATE TABLE mtg_sign_declines (
  request_id   TEXT NOT NULL,
  seq          INTEGER NOT NULL,
  society_id   TEXT NOT NULL,
  reason       TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 300),
  PRIMARY KEY (request_id, seq),
  FOREIGN KEY (request_id, seq) REFERENCES mtg_sign_rows(request_id, seq)
);

-- ---------------------------------------------------------------------------------------------------------------- the request
CREATE TRIGGER trg_mtg_sign_requests_update BEFORE UPDATE ON mtg_sign_requests
WHEN OLD.status = 'FINAL' OR OLD.superseded_at IS NOT NULL
  OR NEW.id <> OLD.id OR NEW.society_id <> OLD.society_id OR NEW.meeting_id <> OLD.meeting_id OR NEW.title <> OLD.title OR NEW.fingerprint <> OLD.fingerprint
  OR NEW.threshold <> OLD.threshold OR NEW.signer_count <> OLD.signer_count OR NEW.deadline_at <> OLD.deadline_at OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at OR NEW.result_version <> OLD.result_version
  OR (NEW.superseded_at IS NOT NULL AND (NEW.row_count <> OLD.row_count OR NEW.head_hash <> OLD.head_hash OR NEW.status <> OLD.status))
  OR (NEW.superseded_at IS NULL AND NEW.row_count <> OLD.row_count + 1)
BEGIN SELECT RAISE(ABORT, 'a signing request is immutable once final or replaced; it only takes the next row or is replaced'); END;
-- FINAL means the signatures reached the threshold, and the threshold being reached means FINAL
CREATE TRIGGER trg_mtg_sign_requests_final BEFORE UPDATE ON mtg_sign_requests
WHEN NEW.superseded_at IS NULL AND (NEW.status = 'FINAL') <> ((SELECT COUNT(*) FROM mtg_sign_rows WHERE request_id = OLD.id AND action = 'sign') >= OLD.threshold)
BEGIN SELECT RAISE(ABORT, 'final exactly when the signatures reach the threshold'); END;
-- the FINAL mark itself is refused when the result changed since the request was made
CREATE TRIGGER trg_mtg_sign_requests_final_version BEFORE UPDATE ON mtg_sign_requests
WHEN NEW.status = 'FINAL' AND OLD.status <> 'FINAL' AND OLD.result_version <> COALESCE((SELECT v FROM mtg_result_versions WHERE meeting_id = OLD.meeting_id), 0)
BEGIN SELECT RAISE(ABORT, 'the result changed since this request was made: it cannot become final'); END;
CREATE TRIGGER trg_mtg_sign_requests_no_delete BEFORE DELETE ON mtg_sign_requests
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a signing request is append-only'); END;
-- a new request only while the meeting has begun (it is open, adjourned or closed), and only while the one before is replaced
CREATE TRIGGER trg_mtg_sign_requests_insert BEFORE INSERT ON mtg_sign_requests
WHEN (SELECT status FROM mtg_meetings WHERE id = NEW.meeting_id) NOT IN ('open', 'adjourned', 'closed') OR NEW.status <> 'OPEN' OR NEW.row_count <> 0
  OR EXISTS (SELECT 1 FROM mtg_sign_requests WHERE meeting_id = NEW.meeting_id AND status = 'FINAL')
  OR NEW.result_version <> COALESCE((SELECT v FROM mtg_result_versions WHERE meeting_id = NEW.meeting_id), 0)
BEGIN SELECT RAISE(ABORT, 'a result that is signed and final cannot be asked again, and a request needs the result as it is now'); END;

-- ---------------------------------------------------------------------------------------------------------------- the links
CREATE TRIGGER trg_mtg_sign_invitations_update BEFORE UPDATE ON mtg_sign_invitations
WHEN NEW.token_hash <> OLD.token_hash OR NEW.request_id <> OLD.request_id OR NEW.society_id <> OLD.society_id OR NEW.seq <> OLD.seq OR NEW.person <> OLD.person
  OR NEW.code_salt <> OLD.code_salt OR NEW.code_hash <> OLD.code_hash OR NEW.expires_at <> OLD.expires_at OR NEW.max_attempts <> OLD.max_attempts
  OR NEW.attempts < OLD.attempts OR NEW.attempts > OLD.attempts + 1
  OR (NEW.state <> OLD.state AND NOT (OLD.state = 'pending' AND NEW.state IN ('used', 'declined', 'locked')
       OR (OLD.state IN ('used', 'declined') AND NEW.state = 'pending')))
BEGIN SELECT RAISE(ABORT, 'a link is immutable except for its attempts and its one use'); END;
-- a link that has been answered (a row exists) is never given back
CREATE TRIGGER trg_mtg_sign_invitations_no_reuse BEFORE UPDATE ON mtg_sign_invitations
WHEN OLD.state IN ('used', 'declined') AND NEW.state = 'pending' AND EXISTS (SELECT 1 FROM mtg_sign_rows WHERE request_id = OLD.request_id AND person = OLD.person)
BEGIN SELECT RAISE(ABORT, 'a link that was answered cannot be used again'); END;
CREATE TRIGGER trg_mtg_sign_invitations_no_delete BEFORE DELETE ON mtg_sign_invitations
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a link is append-only'); END;
-- links are made together with the request, never added later
CREATE TRIGGER trg_mtg_sign_invitations_insert BEFORE INSERT ON mtg_sign_invitations
WHEN NEW.state <> 'pending' OR NEW.attempts <> 0 OR (SELECT row_count FROM mtg_sign_requests WHERE id = NEW.request_id) <> 0
  OR (SELECT COUNT(*) FROM mtg_sign_invitations WHERE request_id = NEW.request_id) >= (SELECT signer_count FROM mtg_sign_requests WHERE id = NEW.request_id)
BEGIN SELECT RAISE(ABORT, 'links are made with the request and are as many as the people asked'); END;

-- ---------------------------------------------------------------------------------------------------------------- the rows (the chain)
CREATE TRIGGER trg_mtg_sign_rows_insert BEFORE INSERT ON mtg_sign_rows
WHEN (SELECT status FROM mtg_sign_requests WHERE id = NEW.request_id) <> 'OPEN'
  OR (SELECT superseded_at FROM mtg_sign_requests WHERE id = NEW.request_id) IS NOT NULL
  OR NEW.doc_fingerprint <> (SELECT fingerprint FROM mtg_sign_requests WHERE id = NEW.request_id)
  OR NEW.seq <> (SELECT row_count FROM mtg_sign_requests WHERE id = NEW.request_id)
  OR NEW.prev_hash <> (SELECT head_hash FROM mtg_sign_requests WHERE id = NEW.request_id)
  OR (NEW.action = 'sign' AND (SELECT COUNT(*) FROM mtg_sign_rows WHERE request_id = NEW.request_id AND action = 'sign') >= (SELECT threshold FROM mtg_sign_requests WHERE id = NEW.request_id))
  OR NOT EXISTS (SELECT 1 FROM mtg_sign_invitations WHERE request_id = NEW.request_id AND person = NEW.person AND state = CASE NEW.action WHEN 'sign' THEN 'used' ELSE 'declined' END)
BEGIN SELECT RAISE(ABORT, 'a signature is written only for an open request, in order, within the threshold, and only after its link was used'); END;
-- a signature only for the result as it was when the request was made: the row of the batch is refused, so nothing of that batch (the head, the FINAL mark) is written
CREATE TRIGGER trg_mtg_sign_rows_version BEFORE INSERT ON mtg_sign_rows
WHEN NEW.action = 'sign' AND (SELECT result_version FROM mtg_sign_requests WHERE id = NEW.request_id) <> COALESCE((SELECT v FROM mtg_result_versions WHERE meeting_id = (SELECT meeting_id FROM mtg_sign_requests WHERE id = NEW.request_id)), 0)
BEGIN SELECT RAISE(ABORT, 'the result changed since this request was made: the signature is refused'); END;
CREATE TRIGGER trg_mtg_sign_rows_no_update BEFORE UPDATE ON mtg_sign_rows BEGIN SELECT RAISE(ABORT, 'a signature row is append-only'); END;
CREATE TRIGGER trg_mtg_sign_rows_no_delete BEFORE DELETE ON mtg_sign_rows
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a signature row is append-only'); END;

CREATE TRIGGER trg_mtg_sign_declines_no_update BEFORE UPDATE ON mtg_sign_declines BEGIN SELECT RAISE(ABORT, 'a decline is append-only'); END;
CREATE TRIGGER trg_mtg_sign_declines_no_delete BEFORE DELETE ON mtg_sign_declines
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a decline is append-only'); END;
CREATE TRIGGER trg_mtg_sign_declines_insert BEFORE INSERT ON mtg_sign_declines
WHEN NOT EXISTS (SELECT 1 FROM mtg_sign_rows WHERE request_id = NEW.request_id AND seq = NEW.seq AND action = 'decline')
BEGIN SELECT RAISE(ABORT, 'a reason belongs to a decline'); END;
-- a decline row cannot stand without its reason, which is written in the same batch, so the check is made when the batch is built (the store writes both together)

-- ---------------------------------------------------------------------------------------------------------------- nothing about the result changes after FINAL
CREATE TRIGGER trg_mtg_sign_final_motions_ins BEFORE INSERT ON mtg_motions
WHEN EXISTS (SELECT 1 FROM mtg_sign_requests WHERE meeting_id = NEW.meeting_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this meeting is signed and final: it is immutable'); END;
CREATE TRIGGER trg_mtg_sign_final_motions_upd BEFORE UPDATE ON mtg_motions
WHEN EXISTS (SELECT 1 FROM mtg_sign_requests WHERE meeting_id = OLD.meeting_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this meeting is signed and final: it is immutable'); END;
CREATE TRIGGER trg_mtg_sign_final_results_ins BEFORE INSERT ON mtg_results
WHEN EXISTS (SELECT 1 FROM mtg_sign_requests WHERE meeting_id = NEW.meeting_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this meeting is signed and final: it is immutable'); END;
CREATE TRIGGER trg_mtg_sign_final_items_ins BEFORE INSERT ON mtg_items
WHEN EXISTS (SELECT 1 FROM mtg_sign_requests WHERE meeting_id = NEW.meeting_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this meeting is signed and final: it is immutable'); END;
CREATE TRIGGER trg_mtg_sign_final_items_upd BEFORE UPDATE ON mtg_items
WHEN EXISTS (SELECT 1 FROM mtg_sign_requests WHERE meeting_id = OLD.meeting_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this meeting is signed and final: it is immutable'); END;
CREATE TRIGGER trg_mtg_sign_final_items_del BEFORE DELETE ON mtg_items
WHEN EXISTS (SELECT 1 FROM mtg_sign_requests WHERE meeting_id = OLD.meeting_id AND status = 'FINAL') AND (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'the result of this meeting is signed and final: it is immutable'); END;
CREATE TRIGGER trg_mtg_sign_final_votes_ins BEFORE INSERT ON mtg_votes
WHEN EXISTS (SELECT 1 FROM mtg_sign_requests WHERE meeting_id = NEW.meeting_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this meeting is signed and final: it is immutable'); END;
CREATE TRIGGER trg_mtg_sign_final_votes_upd BEFORE UPDATE ON mtg_votes
WHEN EXISTS (SELECT 1 FROM mtg_sign_requests WHERE meeting_id = OLD.meeting_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this meeting is signed and final: it is immutable'); END;
CREATE TRIGGER trg_mtg_sign_final_cast_ins BEFORE INSERT ON mtg_vote_cast
WHEN EXISTS (SELECT 1 FROM mtg_sign_requests WHERE meeting_id = (SELECT meeting_id FROM mtg_votes WHERE motion_id = NEW.motion_id) AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this meeting is signed and final: it is immutable'); END;
