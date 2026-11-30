-- Meetings, MT-3: weighted quorum, a repeat quorum for an adjourned sitting, a fallback minimum, a failure action, and "taken without quorum".
-- Additive only: columns with no default that changes anything (NULL / 0), no new table, no existing row changes. Apply it before the code that uses it.
-- No law number is in this file or in the code: every value is typed by the Organizer in the rules of the kind of meeting, and a rule that is not typed is NULL = nothing changes.
-- What the database keeps itself, whatever the code does:
--   * the values are in range (the CHECKs below)
--   * a result may say "taken without quorum" only when the Organizer's rule for that kind of meeting says expressly that business may go on without a quorum
--     or when the vote of that motion already carries the mark (earned while the rule said so): a rule edited since cannot take the mark off the result
ALTER TABLE mtg_rules ADD COLUMN quorum_basis TEXT CHECK (quorum_basis IS NULL OR quorum_basis IN ('head','weight'));          -- NULL = head count (as before)
ALTER TABLE mtg_rules ADD COLUMN repeat_quorum_percent INTEGER CHECK (repeat_quorum_percent IS NULL OR repeat_quorum_percent BETWEEN 0 AND 100); -- for a sitting after the first; NULL = the usual percent
ALTER TABLE mtg_rules ADD COLUMN fallback_min_persons INTEGER CHECK (fallback_min_persons IS NULL OR fallback_min_persons BETWEEN 1 AND 100000); -- for a sitting after the first: this many people present meet the quorum
ALTER TABLE mtg_rules ADD COLUMN failure_action TEXT CHECK (failure_action IS NULL OR length(failure_action) BETWEEN 2 AND 300); -- the next step the Organizer wrote for a meeting without quorum
ALTER TABLE mtg_rules ADD COLUMN proceed_without_quorum INTEGER CHECK (proceed_without_quorum IS NULL OR proceed_without_quorum IN (0,1)); -- 1 = the Organizer expressly allows business without a quorum

-- the final (frozen) voter list a weighted quorum reads, pinned when the meeting opens
ALTER TABLE mtg_meetings ADD COLUMN quorum_pub_id TEXT;

-- how a decision was taken: the basis the quorum was read on and whether it was taken without quorum
ALTER TABLE mtg_results ADD COLUMN quorum_basis TEXT CHECK (quorum_basis IS NULL OR quorum_basis IN ('head','weight'));   -- 'weight' = the three quorum figures are in thousandths
ALTER TABLE mtg_results ADD COLUMN without_quorum INTEGER NOT NULL DEFAULT 0 CHECK (without_quorum IN (0,1));
ALTER TABLE mtg_votes   ADD COLUMN without_quorum INTEGER NOT NULL DEFAULT 0 CHECK (without_quorum IN (0,1));
ALTER TABLE mtg_votes   ADD COLUMN quorum_basis TEXT CHECK (quorum_basis IS NULL OR quorum_basis IN ('head','weight'));

CREATE TRIGGER trg_mtg_results_without_quorum BEFORE INSERT ON mtg_results
WHEN NEW.without_quorum = 1 AND NOT EXISTS (SELECT 1 FROM mtg_votes v WHERE v.motion_id = NEW.motion_id AND v.without_quorum = 1) AND NOT EXISTS (SELECT 1 FROM mtg_meetings m JOIN mtg_rules r ON r.society_id = m.society_id AND r.meeting_type = m.meeting_type WHERE m.id = NEW.meeting_id AND r.proceed_without_quorum = 1)
BEGIN SELECT RAISE(ABORT, 'guard_failed:The rules for this kind of meeting do not say that business may go on without a quorum.::end'); END;
CREATE TRIGGER trg_mtg_votes_without_quorum BEFORE INSERT ON mtg_votes
WHEN NEW.without_quorum = 1 AND NOT EXISTS (SELECT 1 FROM mtg_meetings m JOIN mtg_rules r ON r.society_id = m.society_id AND r.meeting_type = m.meeting_type WHERE m.id = NEW.meeting_id AND r.proceed_without_quorum = 1)
BEGIN SELECT RAISE(ABORT, 'guard_failed:The rules for this kind of meeting do not say that business may go on without a quorum.::end'); END;
-- a vote may gain the mark when it is closed (the quorum was lost while it was open) only under the same express rule, and a mark is never taken off
CREATE TRIGGER trg_mtg_votes_without_quorum_close BEFORE UPDATE ON mtg_votes
WHEN NEW.without_quorum = 1 AND OLD.without_quorum = 0 AND NOT EXISTS (SELECT 1 FROM mtg_meetings m JOIN mtg_rules r ON r.society_id = m.society_id AND r.meeting_type = m.meeting_type WHERE m.id = NEW.meeting_id AND r.proceed_without_quorum = 1)
BEGIN SELECT RAISE(ABORT, 'guard_failed:The rules for this kind of meeting do not say that business may go on without a quorum.::end'); END;
CREATE TRIGGER trg_mtg_votes_without_quorum_kept BEFORE UPDATE ON mtg_votes
WHEN OLD.without_quorum = 1 AND NEW.without_quorum = 0
BEGIN SELECT RAISE(ABORT, 'a mark of business without a quorum is never taken off'); END;
