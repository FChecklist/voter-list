-- Elections, EL-7 (first slice): the declared result of an election is signed by named persons (returning officer, counting agents, chair), each with their own e-mail link and 6-digit code (n of m).
-- Dark with the rest of Elections (nothing answers unless ELECTIONS_ENABLED is "1"). Additive only: new tables, new triggers; no existing table or column changes, and an election with no signing rule behaves exactly as before.
-- Apply this before the code is deployed. Until it is applied nothing about election signing is read or written, and DECLARE and the erasing of a list go on working as before.
-- This is an e-mail code confirmation. Whether it counts as a legal signature is to be verified with a local lawyer.
--
-- The tables follow the SignoffStore of the vendored signoff library (src/vendor/signoff, unchanged), as migration 0027 does for meetings. The rules live in the database as well as in the code:
--   * the Organizer may set a rule (n of m, the signers, the hours they have): el_sign_rules. With no rule, DECLARE is as it was.
--   * with a rule, an election cannot become 'declared' unless a signing request for it is FINAL (trigger), and FINAL means the signatures reached the threshold
--   * a request, a signature and the FINAL mark are refused unless counting is finished (status 'counted'), the latest count reconciled, no challenge is open, and the election is not cancelled
--   * a signature (and so FINAL) is written only while the declared result is exactly as it was when the request was made: every table that feeds the fingerprint bumps a version counter (el_sign_versions), and the row insert is refused if it moved
--   * once a request is FINAL nothing that feeds the result can be added or changed (counts, posts, nominations, challenges, ballots, register, receipts), and the request itself is frozen
-- Ballot secrecy is not touched: no ballot column, no register column is added; the version triggers on the ballot tables read the election id only (a ballot has no voter and no time), and a signer is shown the declared totals only.
-- Everything can be removed only when the list itself has been erased (the erase batch sets erased_at first).
PRAGMA foreign_keys = ON;

-- The rule of the Organizer. Personal data (e-mail IDs of signers) lives here and in the invitations; both are erased with the list.
CREATE TABLE el_sign_rules (
  election_id  TEXT PRIMARY KEY REFERENCES el_elections(id),
  society_id   TEXT NOT NULL,
  threshold    INTEGER NOT NULL CHECK (threshold >= 1),                          -- N
  signer_count INTEGER NOT NULL CHECK (signer_count BETWEEN 1 AND 10),           -- M
  signers_json TEXT NOT NULL,                                                    -- the e-mail IDs, in the order the Organizer wrote them
  window_hours INTEGER NOT NULL CHECK (window_hours BETWEEN 1 AND 720),          -- how long the links last once DECLARE has asked
  set_by       TEXT NOT NULL,                                                    -- private code, never an e-mail ID
  set_at       INTEGER NOT NULL,
  CHECK (threshold <= signer_count)
);

-- The version of the declared result of an election: a counter bumped by triggers on every table and column that feeds the fingerprint (src/election-signing.ts resultOf). A missing row means version 0.
CREATE TABLE el_sign_versions (
  election_id TEXT PRIMARY KEY,
  society_id  TEXT NOT NULL,
  v           INTEGER NOT NULL CHECK (v >= 0)
);

CREATE TABLE el_sign_requests (
  id           TEXT PRIMARY KEY,
  society_id   TEXT NOT NULL,
  election_id  TEXT NOT NULL REFERENCES el_elections(id),
  count_no     INTEGER NOT NULL,                                                 -- the count the request stands for; it must still be the latest one
  title        TEXT NOT NULL CHECK (length(title) BETWEEN 2 AND 200),
  fingerprint  TEXT NOT NULL CHECK (length(fingerprint) = 64),
  result_version INTEGER NOT NULL CHECK (result_version >= 0),
  threshold    INTEGER NOT NULL CHECK (threshold >= 1),
  signer_count INTEGER NOT NULL CHECK (signer_count >= 1 AND signer_count <= 10 AND threshold <= signer_count),
  deadline_at  INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'FINAL')),
  head_hash    TEXT NOT NULL,
  row_count    INTEGER NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  created_by   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  superseded_at INTEGER,
  UNIQUE (society_id, id)
);
CREATE UNIQUE INDEX uq_el_sign_requests_live ON el_sign_requests (election_id) WHERE superseded_at IS NULL;

CREATE TABLE el_sign_invitations (
  token_hash   TEXT PRIMARY KEY,
  request_id   TEXT NOT NULL REFERENCES el_sign_requests(id),
  society_id   TEXT NOT NULL,
  seq          INTEGER NOT NULL CHECK (seq >= 1),
  person       TEXT NOT NULL,
  code_salt    TEXT NOT NULL,
  code_hash    TEXT NOT NULL,
  expires_at   INTEGER NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL CHECK (max_attempts BETWEEN 1 AND 10),
  state        TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'used', 'declined', 'locked')),
  CHECK (attempts >= 0 AND attempts <= max_attempts),
  UNIQUE (request_id, person),
  UNIQUE (request_id, seq)
);

CREATE TABLE el_sign_rows (
  request_id   TEXT NOT NULL REFERENCES el_sign_requests(id),
  society_id   TEXT NOT NULL,
  seq          INTEGER NOT NULL CHECK (seq >= 0),
  action       TEXT NOT NULL CHECK (action IN ('sign', 'decline')),
  person       TEXT NOT NULL,
  at           TEXT NOT NULL,
  doc_fingerprint TEXT NOT NULL CHECK (length(doc_fingerprint) = 64),
  code_proof   TEXT NOT NULL,
  prev_hash    TEXT NOT NULL,
  hash         TEXT NOT NULL,
  PRIMARY KEY (request_id, seq),
  UNIQUE (request_id, person)
);
CREATE TABLE el_sign_declines (
  request_id   TEXT NOT NULL,
  seq          INTEGER NOT NULL,
  society_id   TEXT NOT NULL,
  reason       TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 300),
  PRIMARY KEY (request_id, seq),
  FOREIGN KEY (request_id, seq) REFERENCES el_sign_rows(request_id, seq)
);

-- ================================================================================================================ the version counter: one trigger for each way an input of the fingerprint can change
-- Inputs of the fingerprint (the declared result): el_elections (id, society, title, term, mode, weighting, nota, tie rule, uncontested rule, the three list fingerprints and counts, cancelled_at, and any stage change but the last one to 'declared'),
-- el_counts (every insert, update, delete: the tallies, ties and turnout are the latest count), el_posts, el_nominations (the candidates), el_challenges (open or answered decides whether signing may go on),
-- and the box itself once voting has closed: el_ballots, el_voted, el_proxy_voted, el_receipts (the count is a function of them). No other table is an input.
CREATE TRIGGER trg_el_sign_v_elections AFTER UPDATE ON el_elections
WHEN NEW.id IS NOT OLD.id OR NEW.society_id IS NOT OLD.society_id OR NEW.title IS NOT OLD.title OR NEW.term IS NOT OLD.term OR NEW.mode IS NOT OLD.mode OR NEW.weighting IS NOT OLD.weighting OR NEW.nota IS NOT OLD.nota
  OR NEW.tie_rule IS NOT OLD.tie_rule OR NEW.uncontested IS NOT OLD.uncontested OR NEW.roll_pub_id IS NOT OLD.roll_pub_id OR NEW.roll_fingerprint IS NOT OLD.roll_fingerprint OR NEW.roll_voters IS NOT OLD.roll_voters
  OR NEW.roll_weight_milli IS NOT OLD.roll_weight_milli OR NEW.candidates_fingerprint IS NOT OLD.candidates_fingerprint OR NEW.cancelled_at IS NOT OLD.cancelled_at OR NEW.challenge_hours IS NOT OLD.challenge_hours
  OR (NEW.status IS NOT OLD.status AND NEW.status <> 'declared')
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) VALUES (NEW.id, NEW.society_id, 1) ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;

CREATE TRIGGER trg_el_sign_v_counts_ins AFTER INSERT ON el_counts
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT NEW.election_id, society_id, 1 FROM el_elections WHERE id = NEW.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_counts_del AFTER DELETE ON el_counts
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT OLD.election_id, society_id, 1 FROM el_elections WHERE id = OLD.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_counts_upd AFTER UPDATE ON el_counts
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT NEW.election_id, society_id, 1 FROM el_elections WHERE id = NEW.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;

CREATE TRIGGER trg_el_sign_v_posts_ins AFTER INSERT ON el_posts
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT NEW.election_id, society_id, 1 FROM el_elections WHERE id = NEW.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_posts_upd AFTER UPDATE ON el_posts
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT NEW.election_id, society_id, 1 FROM el_elections WHERE id = NEW.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_posts_del AFTER DELETE ON el_posts
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT OLD.election_id, society_id, 1 FROM el_elections WHERE id = OLD.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;

CREATE TRIGGER trg_el_sign_v_noms_ins AFTER INSERT ON el_nominations
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT NEW.election_id, society_id, 1 FROM el_elections WHERE id = NEW.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_noms_upd AFTER UPDATE ON el_nominations
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT NEW.election_id, society_id, 1 FROM el_elections WHERE id = NEW.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_noms_del AFTER DELETE ON el_nominations
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT OLD.election_id, society_id, 1 FROM el_elections WHERE id = OLD.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;

CREATE TRIGGER trg_el_sign_v_chal_ins AFTER INSERT ON el_challenges
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT NEW.election_id, society_id, 1 FROM el_elections WHERE id = NEW.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_chal_upd AFTER UPDATE ON el_challenges
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT NEW.election_id, society_id, 1 FROM el_elections WHERE id = NEW.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_chal_del AFTER DELETE ON el_challenges
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT OLD.election_id, society_id, 1 FROM el_elections WHERE id = OLD.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;

-- the box: while voting is open it changes all the time and nothing can be signed yet (only a counted election can), so only a change after the close moves the version (it also keeps the busy voting path free of extra writes)
CREATE TRIGGER trg_el_sign_v_ballots_ins AFTER INSERT ON el_ballots WHEN (SELECT status FROM el_elections WHERE id = NEW.election_id) IN ('closed', 'counted', 'declared')
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT NEW.election_id, society_id, 1 FROM el_elections WHERE id = NEW.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_ballots_del AFTER DELETE ON el_ballots WHEN (SELECT status FROM el_elections WHERE id = OLD.election_id) IN ('closed', 'counted', 'declared') AND (SELECT erased_at FROM societies WHERE id = (SELECT society_id FROM el_elections WHERE id = OLD.election_id)) IS NULL
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT OLD.election_id, society_id, 1 FROM el_elections WHERE id = OLD.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_voted_ins AFTER INSERT ON el_voted WHEN (SELECT status FROM el_elections WHERE id = NEW.election_id) IN ('closed', 'counted', 'declared')
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT NEW.election_id, society_id, 1 FROM el_elections WHERE id = NEW.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_voted_del AFTER DELETE ON el_voted WHEN (SELECT status FROM el_elections WHERE id = OLD.election_id) IN ('closed', 'counted', 'declared') AND (SELECT erased_at FROM societies WHERE id = (SELECT society_id FROM el_elections WHERE id = OLD.election_id)) IS NULL
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT OLD.election_id, society_id, 1 FROM el_elections WHERE id = OLD.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_proxy_ins AFTER INSERT ON el_proxy_voted WHEN (SELECT status FROM el_elections WHERE id = NEW.election_id) IN ('closed', 'counted', 'declared')
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT NEW.election_id, society_id, 1 FROM el_elections WHERE id = NEW.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_proxy_del AFTER DELETE ON el_proxy_voted WHEN (SELECT status FROM el_elections WHERE id = OLD.election_id) IN ('closed', 'counted', 'declared') AND (SELECT erased_at FROM societies WHERE id = (SELECT society_id FROM el_elections WHERE id = OLD.election_id)) IS NULL
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT OLD.election_id, society_id, 1 FROM el_elections WHERE id = OLD.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_receipts_ins AFTER INSERT ON el_receipts WHEN (SELECT status FROM el_elections WHERE id = NEW.election_id) IN ('closed', 'counted', 'declared')
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT NEW.election_id, society_id, 1 FROM el_elections WHERE id = NEW.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_el_sign_v_receipts_del AFTER DELETE ON el_receipts WHEN (SELECT status FROM el_elections WHERE id = OLD.election_id) IN ('closed', 'counted', 'declared') AND (SELECT erased_at FROM societies WHERE id = (SELECT society_id FROM el_elections WHERE id = OLD.election_id)) IS NULL
BEGIN INSERT INTO el_sign_versions (election_id, society_id, v) SELECT OLD.election_id, society_id, 1 FROM el_elections WHERE id = OLD.election_id ON CONFLICT (election_id) DO UPDATE SET v = v + 1; END;

-- ================================================================================================================ the rule
-- a rule may be set or replaced only while the election is not declared or cancelled, no request is FINAL, and no request is live (a replacing batch replaces the live request first)
CREATE TRIGGER trg_el_sign_rules_ins BEFORE INSERT ON el_sign_rules
WHEN (SELECT status FROM el_elections WHERE id = NEW.election_id) = 'declared' OR (SELECT cancelled_at FROM el_elections WHERE id = NEW.election_id) IS NOT NULL
  OR EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = NEW.election_id AND superseded_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'guard_failed:The signing rule cannot be set now: the result is declared, the election was cancelled, or signers have been asked.::end'); END;
CREATE TRIGGER trg_el_sign_rules_upd BEFORE UPDATE ON el_sign_rules
WHEN NEW.election_id <> OLD.election_id OR NEW.society_id <> OLD.society_id
  OR (SELECT status FROM el_elections WHERE id = OLD.election_id) = 'declared' OR (SELECT cancelled_at FROM el_elections WHERE id = OLD.election_id) IS NOT NULL
  OR EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = OLD.election_id AND superseded_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'guard_failed:The signing rule cannot be changed now: the result is declared, the election was cancelled, or signers have been asked.::end'); END;
CREATE TRIGGER trg_el_sign_rules_no_delete BEFORE DELETE ON el_sign_rules
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a signing rule is kept'); END;

-- with a rule, the election is declared only when the signatures are FINAL (and then in the same batch as the last signature)
CREATE TRIGGER trg_el_sign_declare_needs_final BEFORE UPDATE OF status ON el_elections
WHEN NEW.status = 'declared' AND OLD.status <> 'declared'
  AND EXISTS (SELECT 1 FROM el_sign_rules WHERE election_id = OLD.id)
  AND NOT EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = OLD.id AND status = 'FINAL' AND superseded_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'guard_failed:This election has a signing rule, so the result is declared only when enough people have signed.::end'); END;

-- ================================================================================================================ the request
CREATE TRIGGER trg_el_sign_requests_update BEFORE UPDATE ON el_sign_requests
WHEN OLD.status = 'FINAL' OR OLD.superseded_at IS NOT NULL
  OR NEW.id <> OLD.id OR NEW.society_id <> OLD.society_id OR NEW.election_id <> OLD.election_id OR NEW.count_no <> OLD.count_no OR NEW.title <> OLD.title OR NEW.fingerprint <> OLD.fingerprint
  OR NEW.threshold <> OLD.threshold OR NEW.signer_count <> OLD.signer_count OR NEW.deadline_at <> OLD.deadline_at OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at OR NEW.result_version <> OLD.result_version
  OR (NEW.superseded_at IS NOT NULL AND (NEW.row_count <> OLD.row_count OR NEW.head_hash <> OLD.head_hash OR NEW.status <> OLD.status))
  OR (NEW.superseded_at IS NULL AND NEW.row_count <> OLD.row_count + 1)
BEGIN SELECT RAISE(ABORT, 'a signing request is immutable once final or replaced; it only takes the next row or is replaced'); END;
CREATE TRIGGER trg_el_sign_requests_final BEFORE UPDATE ON el_sign_requests
WHEN NEW.superseded_at IS NULL AND (NEW.status = 'FINAL') <> ((SELECT COUNT(*) FROM el_sign_rows WHERE request_id = OLD.id AND action = 'sign') >= OLD.threshold)
BEGIN SELECT RAISE(ABORT, 'final exactly when the signatures reach the threshold'); END;
-- the FINAL mark itself: the result as it was, counting finished, the count still the latest and reconciled, no challenge open, not cancelled
CREATE TRIGGER trg_el_sign_requests_final_version BEFORE UPDATE ON el_sign_requests
WHEN NEW.status = 'FINAL' AND OLD.status <> 'FINAL' AND OLD.result_version <> COALESCE((SELECT v FROM el_sign_versions WHERE election_id = OLD.election_id), 0)
BEGIN SELECT RAISE(ABORT, 'the result changed since this request was made: it cannot become final'); END;
CREATE TRIGGER trg_el_sign_requests_final_state BEFORE UPDATE ON el_sign_requests
WHEN NEW.status = 'FINAL' AND OLD.status <> 'FINAL'
  AND (  (SELECT status FROM el_elections WHERE id = OLD.election_id) <> 'counted'
      OR (SELECT cancelled_at FROM el_elections WHERE id = OLD.election_id) IS NOT NULL
      OR EXISTS (SELECT 1 FROM el_challenges WHERE election_id = OLD.election_id AND status = 'open')
      OR OLD.count_no IS NOT (SELECT MAX(count_no) FROM el_counts WHERE election_id = OLD.election_id)
      OR (SELECT reconciled FROM el_counts WHERE election_id = OLD.election_id AND count_no = OLD.count_no) IS NOT 1)
BEGIN SELECT RAISE(ABORT, 'counting is not finished or not agreed: the result cannot become final'); END;
CREATE TRIGGER trg_el_sign_requests_no_delete BEFORE DELETE ON el_sign_requests
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a signing request is append-only'); END;
-- a request only for a counted election whose latest count agreed, with no open challenge, matching the rule, and only for the result as it is now
CREATE TRIGGER trg_el_sign_requests_insert BEFORE INSERT ON el_sign_requests
WHEN NEW.status <> 'OPEN' OR NEW.row_count <> 0
  OR EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = NEW.election_id AND status = 'FINAL')
  OR NEW.result_version <> COALESCE((SELECT v FROM el_sign_versions WHERE election_id = NEW.election_id), 0)
  OR NOT EXISTS (SELECT 1 FROM el_sign_rules r WHERE r.election_id = NEW.election_id AND r.threshold = NEW.threshold AND r.signer_count = NEW.signer_count)
BEGIN SELECT RAISE(ABORT, 'a result that is signed and final cannot be asked again, and a request needs the result as it is now and the rule of the Organizer'); END;
CREATE TRIGGER trg_el_sign_requests_counted BEFORE INSERT ON el_sign_requests
WHEN (SELECT status FROM el_elections WHERE id = NEW.election_id) <> 'counted'
  OR (SELECT cancelled_at FROM el_elections WHERE id = NEW.election_id) IS NOT NULL
  OR EXISTS (SELECT 1 FROM el_challenges WHERE election_id = NEW.election_id AND status = 'open')
  OR NEW.count_no IS NOT (SELECT MAX(count_no) FROM el_counts WHERE election_id = NEW.election_id)
  OR (SELECT reconciled FROM el_counts WHERE election_id = NEW.election_id AND count_no = NEW.count_no) IS NOT 1
BEGIN SELECT RAISE(ABORT, 'counting is not finished or not agreed: the result cannot be asked for signing'); END;

-- ================================================================================================================ the links
CREATE TRIGGER trg_el_sign_invitations_update BEFORE UPDATE ON el_sign_invitations
WHEN NEW.token_hash <> OLD.token_hash OR NEW.request_id <> OLD.request_id OR NEW.society_id <> OLD.society_id OR NEW.seq <> OLD.seq OR NEW.person <> OLD.person
  OR NEW.code_salt <> OLD.code_salt OR NEW.code_hash <> OLD.code_hash OR NEW.expires_at <> OLD.expires_at OR NEW.max_attempts <> OLD.max_attempts
  OR NEW.attempts < OLD.attempts OR NEW.attempts > OLD.attempts + 1
  OR (NEW.state <> OLD.state AND NOT (OLD.state = 'pending' AND NEW.state IN ('used', 'declined', 'locked')
       OR (OLD.state IN ('used', 'declined') AND NEW.state = 'pending')))
BEGIN SELECT RAISE(ABORT, 'a link is immutable except for its attempts and its one use'); END;
CREATE TRIGGER trg_el_sign_invitations_no_reuse BEFORE UPDATE ON el_sign_invitations
WHEN OLD.state IN ('used', 'declined') AND NEW.state = 'pending' AND EXISTS (SELECT 1 FROM el_sign_rows WHERE request_id = OLD.request_id AND person = OLD.person)
BEGIN SELECT RAISE(ABORT, 'a link that was answered cannot be used again'); END;
CREATE TRIGGER trg_el_sign_invitations_no_delete BEFORE DELETE ON el_sign_invitations
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a link is append-only'); END;
CREATE TRIGGER trg_el_sign_invitations_insert BEFORE INSERT ON el_sign_invitations
WHEN NEW.state <> 'pending' OR NEW.attempts <> 0 OR (SELECT row_count FROM el_sign_requests WHERE id = NEW.request_id) <> 0
  OR (SELECT COUNT(*) FROM el_sign_invitations WHERE request_id = NEW.request_id) >= (SELECT signer_count FROM el_sign_requests WHERE id = NEW.request_id)
BEGIN SELECT RAISE(ABORT, 'links are made with the request and are as many as the people asked'); END;

-- ================================================================================================================ the rows (the chain)
CREATE TRIGGER trg_el_sign_rows_insert BEFORE INSERT ON el_sign_rows
WHEN (SELECT status FROM el_sign_requests WHERE id = NEW.request_id) <> 'OPEN'
  OR (SELECT superseded_at FROM el_sign_requests WHERE id = NEW.request_id) IS NOT NULL
  OR NEW.doc_fingerprint <> (SELECT fingerprint FROM el_sign_requests WHERE id = NEW.request_id)
  OR NEW.seq <> (SELECT row_count FROM el_sign_requests WHERE id = NEW.request_id)
  OR NEW.prev_hash <> (SELECT head_hash FROM el_sign_requests WHERE id = NEW.request_id)
  OR (NEW.action = 'sign' AND (SELECT COUNT(*) FROM el_sign_rows WHERE request_id = NEW.request_id AND action = 'sign') >= (SELECT threshold FROM el_sign_requests WHERE id = NEW.request_id))
  OR NOT EXISTS (SELECT 1 FROM el_sign_invitations WHERE request_id = NEW.request_id AND person = NEW.person AND state = CASE NEW.action WHEN 'sign' THEN 'used' ELSE 'declined' END)
BEGIN SELECT RAISE(ABORT, 'a signature is written only for an open request, in order, within the threshold, and only after its link was used'); END;
-- a signature only for the result as it was when the request was made
CREATE TRIGGER trg_el_sign_rows_version BEFORE INSERT ON el_sign_rows
WHEN NEW.action = 'sign' AND (SELECT result_version FROM el_sign_requests WHERE id = NEW.request_id) <> COALESCE((SELECT v FROM el_sign_versions WHERE election_id = (SELECT election_id FROM el_sign_requests WHERE id = NEW.request_id)), 0)
BEGIN SELECT RAISE(ABORT, 'the result changed since this request was made: the signature is refused'); END;
-- and only while counting is finished and agreed: a counted election, the count of the request still the latest and reconciled, no challenge open, not cancelled
CREATE TRIGGER trg_el_sign_rows_counted BEFORE INSERT ON el_sign_rows
WHEN NEW.action = 'sign' AND (
     (SELECT e.status FROM el_elections e JOIN el_sign_requests q ON q.election_id = e.id WHERE q.id = NEW.request_id) <> 'counted'
  OR (SELECT e.cancelled_at FROM el_elections e JOIN el_sign_requests q ON q.election_id = e.id WHERE q.id = NEW.request_id) IS NOT NULL
  OR EXISTS (SELECT 1 FROM el_challenges c JOIN el_sign_requests q ON q.election_id = c.election_id WHERE q.id = NEW.request_id AND c.status = 'open')
  OR (SELECT q.count_no FROM el_sign_requests q WHERE q.id = NEW.request_id) IS NOT (SELECT MAX(c.count_no) FROM el_counts c JOIN el_sign_requests q ON q.election_id = c.election_id WHERE q.id = NEW.request_id)
  OR (SELECT c.reconciled FROM el_counts c JOIN el_sign_requests q ON q.election_id = c.election_id AND q.count_no = c.count_no WHERE q.id = NEW.request_id) IS NOT 1)
BEGIN SELECT RAISE(ABORT, 'counting is not finished or not agreed: the signature is refused'); END;
CREATE TRIGGER trg_el_sign_rows_no_update BEFORE UPDATE ON el_sign_rows BEGIN SELECT RAISE(ABORT, 'a signature row is append-only'); END;
CREATE TRIGGER trg_el_sign_rows_no_delete BEFORE DELETE ON el_sign_rows
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a signature row is append-only'); END;

CREATE TRIGGER trg_el_sign_declines_no_update BEFORE UPDATE ON el_sign_declines BEGIN SELECT RAISE(ABORT, 'a decline is append-only'); END;
CREATE TRIGGER trg_el_sign_declines_no_delete BEFORE DELETE ON el_sign_declines
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a decline is append-only'); END;
CREATE TRIGGER trg_el_sign_declines_insert BEFORE INSERT ON el_sign_declines
WHEN NOT EXISTS (SELECT 1 FROM el_sign_rows WHERE request_id = NEW.request_id AND seq = NEW.seq AND action = 'decline')
BEGIN SELECT RAISE(ABORT, 'a reason belongs to a decline'); END;

-- ================================================================================================================ nothing that feeds the result changes after FINAL
-- (a request that is FINAL and not replaced; the erase batch deletes rows and is not stopped: no delete trigger below, and the older append-only locks stay as they are)
CREATE TRIGGER trg_el_sign_final_counts_ins BEFORE INSERT ON el_counts
WHEN EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = NEW.election_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this election is signed and final: it is immutable'); END;
CREATE TRIGGER trg_el_sign_final_posts_ins BEFORE INSERT ON el_posts
WHEN EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = NEW.election_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this election is signed and final: it is immutable'); END;
CREATE TRIGGER trg_el_sign_final_posts_upd BEFORE UPDATE ON el_posts
WHEN EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = OLD.election_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this election is signed and final: it is immutable'); END;
CREATE TRIGGER trg_el_sign_final_noms_ins BEFORE INSERT ON el_nominations
WHEN EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = NEW.election_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this election is signed and final: it is immutable'); END;
CREATE TRIGGER trg_el_sign_final_noms_upd BEFORE UPDATE ON el_nominations
WHEN EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = OLD.election_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this election is signed and final: it is immutable'); END;
CREATE TRIGGER trg_el_sign_final_chal_ins BEFORE INSERT ON el_challenges
WHEN EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = NEW.election_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this election is signed and final: it is immutable'); END;
CREATE TRIGGER trg_el_sign_final_chal_upd BEFORE UPDATE ON el_challenges
WHEN EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = OLD.election_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this election is signed and final: it is immutable'); END;
CREATE TRIGGER trg_el_sign_final_ballots_ins BEFORE INSERT ON el_ballots
WHEN EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = NEW.election_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this election is signed and final: it is immutable'); END;
CREATE TRIGGER trg_el_sign_final_voted_ins BEFORE INSERT ON el_voted
WHEN EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = NEW.election_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this election is signed and final: it is immutable'); END;
CREATE TRIGGER trg_el_sign_final_proxy_ins BEFORE INSERT ON el_proxy_voted
WHEN EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = NEW.election_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this election is signed and final: it is immutable'); END;
CREATE TRIGGER trg_el_sign_final_receipts_ins BEFORE INSERT ON el_receipts
WHEN EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = NEW.election_id AND status = 'FINAL')
BEGIN SELECT RAISE(ABORT, 'the result of this election is signed and final: it is immutable'); END;
-- the fields of the election that feed the fingerprint are fixed too (the stage may still move to 'declared', and nothing else of the election is in the result)
CREATE TRIGGER trg_el_sign_final_elections_upd BEFORE UPDATE ON el_elections
WHEN EXISTS (SELECT 1 FROM el_sign_requests WHERE election_id = OLD.id AND status = 'FINAL')
  AND (NEW.id IS NOT OLD.id OR NEW.society_id IS NOT OLD.society_id OR NEW.title IS NOT OLD.title OR NEW.term IS NOT OLD.term OR NEW.mode IS NOT OLD.mode OR NEW.weighting IS NOT OLD.weighting OR NEW.nota IS NOT OLD.nota
    OR NEW.tie_rule IS NOT OLD.tie_rule OR NEW.uncontested IS NOT OLD.uncontested OR NEW.roll_pub_id IS NOT OLD.roll_pub_id OR NEW.roll_fingerprint IS NOT OLD.roll_fingerprint OR NEW.roll_voters IS NOT OLD.roll_voters
    OR NEW.roll_weight_milli IS NOT OLD.roll_weight_milli OR NEW.candidates_fingerprint IS NOT OLD.candidates_fingerprint OR NEW.cancelled_at IS NOT OLD.cancelled_at OR NEW.challenge_hours IS NOT OLD.challenge_hours
    OR (NEW.status IS NOT OLD.status AND NEW.status <> 'declared'))
BEGIN SELECT RAISE(ABORT, 'the result of this election is signed and final: it is immutable'); END;
