-- Meetings, MT-7 (first slice): minutes are circulated to the members, may be signed by named signing roles, and are approved at the next meeting, then frozen.
-- Dark with the rest of Meetings (nothing answers unless MEETINGS_ENABLED is "1"). Additive only: new tables and new triggers; no existing table or column changes, and a list with no minutes rule behaves exactly as before.
-- Apply this before the code is deployed. Until it is applied nothing about this is read or written, and approving minutes, the older Meetings features and the erasing of a list go on working.
-- No law number is written here or in the code: the number of days to circulate, the signing roles and the number of signatures are typed by the Organizer. A rule left empty means nothing is shown and nothing is asked.
-- This is an e-mail code confirmation. Whether it counts as a legal signature is to be verified with a local lawyer.
--
-- What the database keeps itself, whatever the code does:
--   * a text counter (mtg_minutes_versions) is bumped by triggers on every insert, change and delete of a minutes row; a request, a signature, the FINAL mark and the approval are all refused if the counter moved since the request was made
--   * a request is made only for the newest draft of a closed meeting, with the fingerprint that draft has; a signature carries that fingerprint (the row insert checks it against the draft as it is now)
--   * when the rule of the list asks for signatures, minutes cannot become approved unless a request for exactly that text is FINAL (the signatures reached the threshold); with no such rule approval is as it was
--   * after approval no request, signature, decline or circulation can be added: the minutes and the signatures are frozen together
--   * a copy of the minutes goes to one person at most once for one version (UNIQUE on the person, and a row that was sent is never changed again)
-- Everything can be removed only when the list itself has been erased (the erase batch sets societies.erased_at first).
PRAGMA foreign_keys = ON;

-- ================================================================================================================ the rule (typed by the Organizer, for each kind of meeting)
CREATE TABLE mtg_minutes_rules (
  society_id     TEXT NOT NULL REFERENCES societies(id),
  meeting_type   TEXT NOT NULL CHECK (meeting_type IN ('annual','special','committee','emergency')),
  circulate_days INTEGER CHECK (circulate_days IS NULL OR circulate_days BETWEEN 0 AND 365),   -- days after the meeting ends by which the minutes should be circulated; NULL = no deadline is shown
  sign_roles     TEXT CHECK (sign_roles IS NULL OR length(sign_roles) BETWEEN 2 AND 120),      -- JSON list of roles of the meeting that sign (chair, secretary, validated_by, supervised_by); NULL = signing is not asked
  sign_threshold INTEGER CHECK (sign_threshold IS NULL OR sign_threshold BETWEEN 1 AND 10),    -- how many distinct signers are needed before approval
  clause         TEXT NOT NULL DEFAULT '' CHECK (length(clause) <= 200),                        -- the bye-law clause relied on
  set_by         TEXT NOT NULL,                                                                  -- private code, never an e-mail ID
  set_at         INTEGER NOT NULL,
  PRIMARY KEY (society_id, meeting_type),
  CHECK ((sign_roles IS NULL) = (sign_threshold IS NULL))
);

-- ================================================================================================================ the text counter: one trigger for each way the text of minutes can change
CREATE TABLE mtg_minutes_versions (
  meeting_id TEXT PRIMARY KEY,
  society_id TEXT NOT NULL,
  v          INTEGER NOT NULL CHECK (v >= 0)
);
-- a new version of the minutes (a correction) is a change: signatures asked on the earlier text no longer count
CREATE TRIGGER trg_mtg_mv_ins AFTER INSERT ON mtg_minutes
BEGIN INSERT INTO mtg_minutes_versions (meeting_id, society_id, v) VALUES (NEW.meeting_id, NEW.society_id, 1) ON CONFLICT (meeting_id) DO UPDATE SET v = v + 1; END;
-- any change of what the fingerprint stands for (the older frozen-minutes trigger refuses these too; this one is for any other writer)
CREATE TRIGGER trg_mtg_mv_upd AFTER UPDATE ON mtg_minutes
WHEN NEW.body IS NOT OLD.body OR NEW.fingerprint IS NOT OLD.fingerprint OR NEW.version IS NOT OLD.version OR NEW.source IS NOT OLD.source OR NEW.id IS NOT OLD.id OR NEW.meeting_id IS NOT OLD.meeting_id
BEGIN INSERT INTO mtg_minutes_versions (meeting_id, society_id, v) VALUES (NEW.meeting_id, NEW.society_id, 1) ON CONFLICT (meeting_id) DO UPDATE SET v = v + 1; END;
CREATE TRIGGER trg_mtg_mv_del AFTER DELETE ON mtg_minutes
BEGIN INSERT INTO mtg_minutes_versions (meeting_id, society_id, v) VALUES (OLD.meeting_id, OLD.society_id, 1) ON CONFLICT (meeting_id) DO UPDATE SET v = v + 1; END;

-- ================================================================================================================ circulation: one row for each person a version was sent to
-- No name and no e-mail ID is kept here: the voter id (checked in code against the roll), a private code of the address, and the hash of the link token (the token itself is never stored).
CREATE TABLE mtg_minutes_recipients (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  society_id  TEXT NOT NULL,
  meeting_id  TEXT NOT NULL,
  minutes_id  TEXT NOT NULL REFERENCES mtg_minutes(id),
  voter_id    TEXT NOT NULL,
  pid         TEXT NOT NULL,                                                      -- private code of the address: two roll lines with one address are one person
  token_hash  TEXT NOT NULL UNIQUE,                                               -- sha256 of the link token
  status      TEXT NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed','sent','failed')),
  claimed_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  at          INTEGER NOT NULL,
  UNIQUE (minutes_id, voter_id),
  UNIQUE (minutes_id, pid)
);
CREATE INDEX idx_mtg_minutes_recipients ON mtg_minutes_recipients (minutes_id, status);
-- a row is made for minutes that are still a draft, of a meeting that is closed
CREATE TRIGGER trg_mtg_minutes_recipients_insert BEFORE INSERT ON mtg_minutes_recipients
WHEN (SELECT status FROM mtg_minutes WHERE id = NEW.minutes_id) <> 'draft' OR NEW.status <> 'claimed'
  OR (SELECT source FROM mtg_minutes WHERE id = NEW.minutes_id) = 'ai' AND (SELECT accepted_at FROM mtg_minutes WHERE id = NEW.minutes_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'guard_failed:Minutes are circulated only while they are a draft, and a draft written by an AI helper only after a person accepted it.::end'); END;
-- who and which version never change; the one move after a send is "failed" back to "claimed" with a fresh link; a row that was sent is never changed
CREATE TRIGGER trg_mtg_minutes_recipients_update BEFORE UPDATE ON mtg_minutes_recipients
WHEN NEW.id <> OLD.id OR NEW.society_id <> OLD.society_id OR NEW.meeting_id <> OLD.meeting_id OR NEW.minutes_id <> OLD.minutes_id OR NEW.voter_id <> OLD.voter_id OR NEW.pid <> OLD.pid
  OR OLD.status = 'sent'
  OR (OLD.status = 'claimed' AND NEW.status NOT IN ('sent','failed','claimed'))
  OR (OLD.status = 'claimed' AND NEW.status = 'claimed' AND NEW.token_hash <> OLD.token_hash)
  OR (OLD.status = 'failed' AND NEW.status <> 'claimed')
  OR (OLD.status = 'failed' AND (SELECT status FROM mtg_minutes WHERE id = OLD.minutes_id) <> 'draft')
BEGIN SELECT RAISE(ABORT, 'the record of who was sent the minutes is append-only: a copy that was sent is never sent again'); END;
CREATE TRIGGER trg_mtg_minutes_recipients_no_delete BEFORE DELETE ON mtg_minutes_recipients
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'the record of who was sent the minutes is append-only'); END;

-- ================================================================================================================ the signing of minutes (tables follow the SignoffStore of the vendored library, as 0027 does for a result)
CREATE TABLE mtg_msign_requests (
  id           TEXT PRIMARY KEY,
  society_id   TEXT NOT NULL,
  meeting_id   TEXT NOT NULL,
  minutes_id   TEXT NOT NULL REFERENCES mtg_minutes(id),
  title        TEXT NOT NULL CHECK (length(title) BETWEEN 2 AND 200),
  fingerprint  TEXT NOT NULL CHECK (length(fingerprint) = 64),                   -- the fingerprint of the exact minutes text (mtg_minutes.fingerprint) at the time of asking
  text_version INTEGER NOT NULL CHECK (text_version >= 0),                       -- mtg_minutes_versions.v read BEFORE the text was read; a signature is accepted only while it is still the same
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
CREATE UNIQUE INDEX uq_mtg_msign_requests_live ON mtg_msign_requests (minutes_id) WHERE superseded_at IS NULL;

CREATE TABLE mtg_msign_invitations (
  token_hash   TEXT PRIMARY KEY,
  request_id   TEXT NOT NULL REFERENCES mtg_msign_requests(id),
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

CREATE TABLE mtg_msign_rows (
  request_id   TEXT NOT NULL REFERENCES mtg_msign_requests(id),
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
CREATE TABLE mtg_msign_declines (
  request_id   TEXT NOT NULL,
  seq          INTEGER NOT NULL,
  society_id   TEXT NOT NULL,
  reason       TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 300),
  PRIMARY KEY (request_id, seq),
  FOREIGN KEY (request_id, seq) REFERENCES mtg_msign_rows(request_id, seq)
);

-- ---------------------------------------------------------------------------------------------------------------- the request
CREATE TRIGGER trg_mtg_msign_requests_update BEFORE UPDATE ON mtg_msign_requests
WHEN OLD.status = 'FINAL' OR OLD.superseded_at IS NOT NULL
  OR NEW.id <> OLD.id OR NEW.society_id <> OLD.society_id OR NEW.meeting_id <> OLD.meeting_id OR NEW.minutes_id <> OLD.minutes_id OR NEW.title <> OLD.title OR NEW.fingerprint <> OLD.fingerprint
  OR NEW.threshold <> OLD.threshold OR NEW.signer_count <> OLD.signer_count OR NEW.deadline_at <> OLD.deadline_at OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at OR NEW.text_version <> OLD.text_version
  OR (NEW.superseded_at IS NOT NULL AND (NEW.row_count <> OLD.row_count OR NEW.head_hash <> OLD.head_hash OR NEW.status <> OLD.status))
  OR (NEW.superseded_at IS NULL AND NEW.row_count <> OLD.row_count + 1)
BEGIN SELECT RAISE(ABORT, 'a signing request is immutable once final or replaced; it only takes the next row or is replaced'); END;
-- FINAL means the signatures reached the threshold, and the threshold being reached means FINAL
CREATE TRIGGER trg_mtg_msign_requests_final BEFORE UPDATE ON mtg_msign_requests
WHEN NEW.superseded_at IS NULL AND (NEW.status = 'FINAL') <> ((SELECT COUNT(*) FROM mtg_msign_rows WHERE request_id = OLD.id AND action = 'sign') >= OLD.threshold)
BEGIN SELECT RAISE(ABORT, 'final exactly when the signatures reach the threshold'); END;
-- the FINAL mark itself: the text exactly as it was, the minutes still a draft and still carrying the fingerprint that was signed
CREATE TRIGGER trg_mtg_msign_requests_final_version BEFORE UPDATE ON mtg_msign_requests
WHEN NEW.status = 'FINAL' AND OLD.status <> 'FINAL'
  AND (OLD.text_version <> COALESCE((SELECT v FROM mtg_minutes_versions WHERE meeting_id = OLD.meeting_id), 0)
    OR (SELECT status FROM mtg_minutes WHERE id = OLD.minutes_id) <> 'draft'
    OR OLD.fingerprint <> (SELECT fingerprint FROM mtg_minutes WHERE id = OLD.minutes_id))
BEGIN SELECT RAISE(ABORT, 'the minutes changed since this request was made: it cannot become final'); END;
CREATE TRIGGER trg_mtg_msign_requests_no_delete BEFORE DELETE ON mtg_msign_requests
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a signing request is append-only'); END;
-- a request only for the newest draft of a closed meeting, as it is now, under a rule of the list that asks for signing, with that rule's threshold
CREATE TRIGGER trg_mtg_msign_requests_insert BEFORE INSERT ON mtg_msign_requests
WHEN NEW.status <> 'OPEN' OR NEW.row_count <> 0
  OR EXISTS (SELECT 1 FROM mtg_msign_requests WHERE minutes_id = NEW.minutes_id AND status = 'FINAL')
  OR NEW.text_version <> COALESCE((SELECT v FROM mtg_minutes_versions WHERE meeting_id = NEW.meeting_id), 0)
  OR (SELECT status FROM mtg_minutes WHERE id = NEW.minutes_id) <> 'draft'
  OR NEW.fingerprint <> (SELECT fingerprint FROM mtg_minutes WHERE id = NEW.minutes_id)
  OR (SELECT version FROM mtg_minutes WHERE id = NEW.minutes_id) <> (SELECT MAX(version) FROM mtg_minutes WHERE meeting_id = NEW.meeting_id)
  OR (SELECT meeting_id FROM mtg_minutes WHERE id = NEW.minutes_id) <> NEW.meeting_id
  OR (SELECT status FROM mtg_meetings WHERE id = NEW.meeting_id) <> 'closed'
  OR (SELECT source FROM mtg_minutes WHERE id = NEW.minutes_id) = 'ai' AND (SELECT accepted_at FROM mtg_minutes WHERE id = NEW.minutes_id) IS NULL
  OR NOT EXISTS (SELECT 1 FROM mtg_minutes_rules r JOIN mtg_meetings m ON m.society_id = r.society_id AND m.meeting_type = r.meeting_type WHERE m.id = NEW.meeting_id AND r.sign_roles IS NOT NULL AND r.sign_threshold = NEW.threshold)
BEGIN SELECT RAISE(ABORT, 'a request needs the newest draft of a closed meeting as it is now, a rule that asks for signing, and minutes that are not yet approved'); END;

-- ---------------------------------------------------------------------------------------------------------------- the links
CREATE TRIGGER trg_mtg_msign_invitations_update BEFORE UPDATE ON mtg_msign_invitations
WHEN NEW.token_hash <> OLD.token_hash OR NEW.request_id <> OLD.request_id OR NEW.society_id <> OLD.society_id OR NEW.seq <> OLD.seq OR NEW.person <> OLD.person
  OR NEW.code_salt <> OLD.code_salt OR NEW.code_hash <> OLD.code_hash OR NEW.expires_at <> OLD.expires_at OR NEW.max_attempts <> OLD.max_attempts
  OR NEW.attempts < OLD.attempts OR NEW.attempts > OLD.attempts + 1
  OR (NEW.state <> OLD.state AND NOT (OLD.state = 'pending' AND NEW.state IN ('used', 'declined', 'locked')
       OR (OLD.state IN ('used', 'declined') AND NEW.state = 'pending')))
BEGIN SELECT RAISE(ABORT, 'a link is immutable except for its attempts and its one use'); END;
CREATE TRIGGER trg_mtg_msign_invitations_no_reuse BEFORE UPDATE ON mtg_msign_invitations
WHEN OLD.state IN ('used', 'declined') AND NEW.state = 'pending' AND EXISTS (SELECT 1 FROM mtg_msign_rows WHERE request_id = OLD.request_id AND person = OLD.person)
BEGIN SELECT RAISE(ABORT, 'a link that was answered cannot be used again'); END;
CREATE TRIGGER trg_mtg_msign_invitations_no_delete BEFORE DELETE ON mtg_msign_invitations
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a link is append-only'); END;
CREATE TRIGGER trg_mtg_msign_invitations_insert BEFORE INSERT ON mtg_msign_invitations
WHEN NEW.state <> 'pending' OR NEW.attempts <> 0 OR (SELECT row_count FROM mtg_msign_requests WHERE id = NEW.request_id) <> 0
  OR (SELECT COUNT(*) FROM mtg_msign_invitations WHERE request_id = NEW.request_id) >= (SELECT signer_count FROM mtg_msign_requests WHERE id = NEW.request_id)
BEGIN SELECT RAISE(ABORT, 'links are made with the request and are as many as the people asked'); END;

-- ---------------------------------------------------------------------------------------------------------------- the rows (the chain)
CREATE TRIGGER trg_mtg_msign_rows_insert BEFORE INSERT ON mtg_msign_rows
WHEN (SELECT status FROM mtg_msign_requests WHERE id = NEW.request_id) <> 'OPEN'
  OR (SELECT superseded_at FROM mtg_msign_requests WHERE id = NEW.request_id) IS NOT NULL
  OR NEW.doc_fingerprint <> (SELECT fingerprint FROM mtg_msign_requests WHERE id = NEW.request_id)
  OR NEW.seq <> (SELECT row_count FROM mtg_msign_requests WHERE id = NEW.request_id)
  OR NEW.prev_hash <> (SELECT head_hash FROM mtg_msign_requests WHERE id = NEW.request_id)
  OR (NEW.action = 'sign' AND (SELECT COUNT(*) FROM mtg_msign_rows WHERE request_id = NEW.request_id AND action = 'sign') >= (SELECT threshold FROM mtg_msign_requests WHERE id = NEW.request_id))
  OR NOT EXISTS (SELECT 1 FROM mtg_msign_invitations WHERE request_id = NEW.request_id AND person = NEW.person AND state = CASE NEW.action WHEN 'sign' THEN 'used' ELSE 'declined' END)
BEGIN SELECT RAISE(ABORT, 'a signature is written only for an open request, in order, within the threshold, and only after its link was used'); END;
-- a signature only for the text exactly as it was when the request was made: the counter has not moved, the minutes are still a draft and still carry the fingerprint that was signed
CREATE TRIGGER trg_mtg_msign_rows_version BEFORE INSERT ON mtg_msign_rows
WHEN NEW.action = 'sign' AND (
     (SELECT text_version FROM mtg_msign_requests WHERE id = NEW.request_id) <> COALESCE((SELECT v FROM mtg_minutes_versions WHERE meeting_id = (SELECT meeting_id FROM mtg_msign_requests WHERE id = NEW.request_id)), 0)
  OR NEW.doc_fingerprint <> (SELECT fingerprint FROM mtg_minutes WHERE id = (SELECT minutes_id FROM mtg_msign_requests WHERE id = NEW.request_id)))
BEGIN SELECT RAISE(ABORT, 'the minutes changed since this request was made: the signature is refused'); END;
-- once the minutes are approved the signatures are frozen with them
CREATE TRIGGER trg_mtg_msign_rows_frozen BEFORE INSERT ON mtg_msign_rows
WHEN (SELECT status FROM mtg_minutes WHERE id = (SELECT minutes_id FROM mtg_msign_requests WHERE id = NEW.request_id)) <> 'draft'
BEGIN SELECT RAISE(ABORT, 'the minutes are approved: the signatures are frozen'); END;
CREATE TRIGGER trg_mtg_msign_rows_no_update BEFORE UPDATE ON mtg_msign_rows BEGIN SELECT RAISE(ABORT, 'a signature row is append-only'); END;
CREATE TRIGGER trg_mtg_msign_rows_no_delete BEFORE DELETE ON mtg_msign_rows
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a signature row is append-only'); END;
CREATE TRIGGER trg_mtg_msign_declines_no_update BEFORE UPDATE ON mtg_msign_declines BEGIN SELECT RAISE(ABORT, 'a decline is append-only'); END;
CREATE TRIGGER trg_mtg_msign_declines_no_delete BEFORE DELETE ON mtg_msign_declines
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a decline is append-only'); END;
CREATE TRIGGER trg_mtg_msign_declines_insert BEFORE INSERT ON mtg_msign_declines
WHEN NOT EXISTS (SELECT 1 FROM mtg_msign_rows WHERE request_id = NEW.request_id AND seq = NEW.seq AND action = 'decline')
BEGIN SELECT RAISE(ABORT, 'a reason belongs to a decline'); END;

-- ================================================================================================================ approval
-- With a rule that asks for signatures, minutes become approved only when a request for exactly this text is FINAL and the text has not moved since. With no such rule, nothing here applies.
CREATE TRIGGER trg_mtg_minutes_approve_needs_signing BEFORE UPDATE ON mtg_minutes
WHEN NEW.status = 'approved' AND OLD.status = 'draft'
  AND EXISTS (SELECT 1 FROM mtg_minutes_rules r JOIN mtg_meetings m ON m.society_id = r.society_id AND m.meeting_type = r.meeting_type WHERE m.id = OLD.meeting_id AND r.sign_roles IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM mtg_msign_requests q WHERE q.minutes_id = OLD.id AND q.status = 'FINAL' AND q.superseded_at IS NULL AND q.fingerprint = OLD.fingerprint
                    AND q.text_version = COALESCE((SELECT v FROM mtg_minutes_versions WHERE meeting_id = OLD.meeting_id), 0))
BEGIN SELECT RAISE(ABORT, 'guard_failed:These minutes need enough signatures on exactly this text before they can be approved.::end'); END;
-- and whatever the rule says now: a request that is FINAL for a text that has since moved never lets the minutes be approved
CREATE TRIGGER trg_mtg_minutes_approve_text_moved BEFORE UPDATE ON mtg_minutes
WHEN NEW.status = 'approved' AND OLD.status = 'draft'
  AND EXISTS (SELECT 1 FROM mtg_msign_requests q WHERE q.minutes_id = OLD.id AND q.superseded_at IS NULL AND q.status = 'FINAL'
                AND q.text_version <> COALESCE((SELECT v FROM mtg_minutes_versions WHERE meeting_id = OLD.meeting_id), 0))
BEGIN SELECT RAISE(ABORT, 'guard_failed:The text of the minutes changed after it was signed. Please ask for signatures again.::end'); END;
