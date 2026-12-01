-- Meetings, MT-7 follow-up (0.26.0): minutes are approved only when the signatures present satisfy the signing rule IN FORCE AT THE MOMENT OF APPROVAL, not the rule that stood when the request was made.
-- Dark with the rest of Meetings. Apply before the code is deployed; until it is applied the code of 0.25.0 behaves as it did (approval checks only that a request for this text is FINAL).
-- Safe on existing rows: no table or column changes, no row is read or written here. One new trigger, and two triggers of 0030 are replaced by the same trigger with ONE relaxation each (below). A rule that is unchanged since the request counts exactly as before.
--
-- What the database now also keeps itself:
--   * minutes cannot become approved unless the number of DIFFERENT people who signed the live FINAL request, and who today hold one of the signing roles of the rule, is at least the rule's number now
--     (the rule is read inside the approving statement itself, so a rule changed at the same moment cannot slip through)
--   * a rule removed means no requirement, as before
--   * a FINAL request that no longer satisfies the rule (the number was raised, or its signers no longer hold a signing role) may be REPLACED by a new request, so signatures can be collected again, but ONLY while the minutes are still the newest DRAFT of a CLOSED meeting (the states in which a new request is possible: same conditions as the insert trigger); a FINAL request that still satisfies the rule is never replaced, and the FINAL request of approved minutes, of an older version, or of a meeting that is no longer closed stays frozen
--     (0030 refused any change to a FINAL request and any new request once one was FINAL, which left raised-rule minutes stuck)
-- The count (signers of request :id who hold a role of the rule) is written out in each place because a trigger cannot call a function.
PRAGMA foreign_keys = ON;

CREATE TRIGGER trg_mtg_minutes_approve_rule_in_force BEFORE UPDATE ON mtg_minutes
WHEN NEW.status = 'approved' AND OLD.status = 'draft'
  AND EXISTS (SELECT 1 FROM mtg_minutes_rules r JOIN mtg_meetings m ON m.society_id = r.society_id AND m.meeting_type = r.meeting_type WHERE m.id = OLD.meeting_id AND r.sign_roles IS NOT NULL AND r.sign_threshold IS NOT NULL
    AND EXISTS (SELECT 1 FROM mtg_msign_requests f WHERE f.minutes_id = OLD.id AND f.status = 'FINAL' AND f.superseded_at IS NULL) -- no final request at all is refused by trg_mtg_minutes_approve_needs_signing, with its own words
    AND r.sign_threshold > (SELECT COUNT(*) FROM mtg_msign_rows sr JOIN mtg_msign_requests q ON q.id = sr.request_id
                             WHERE q.minutes_id = OLD.id AND q.status = 'FINAL' AND q.superseded_at IS NULL AND sr.action = 'sign'
                               AND EXISTS (SELECT 1 FROM mtg_people p WHERE p.meeting_id = OLD.meeting_id AND p.email = sr.person AND instr(r.sign_roles, '"' || p.role || '"') > 0)))
BEGIN SELECT RAISE(ABORT, 'guard_failed:The rule of this kind of meeting now asks for more signatures than these minutes have. Please ask the signers again.::end'); END;

-- 0030's trigger, plus one thing: a FINAL request may take its replaced mark when the rule now asks for more than it has (and nothing else about it changes).
DROP TRIGGER trg_mtg_msign_requests_update;
CREATE TRIGGER trg_mtg_msign_requests_update BEFORE UPDATE ON mtg_msign_requests
WHEN (OLD.status = 'FINAL' AND NOT (NEW.superseded_at IS NOT NULL AND OLD.superseded_at IS NULL
        AND (SELECT status FROM mtg_minutes WHERE id = OLD.minutes_id) = 'draft' -- approved minutes are frozen for good: their final request is approval evidence
        AND (SELECT version FROM mtg_minutes WHERE id = OLD.minutes_id) = (SELECT MAX(version) FROM mtg_minutes WHERE meeting_id = OLD.meeting_id) -- an older version can never be approved, so asking again for it is pointless
        AND (SELECT status FROM mtg_meetings WHERE id = OLD.meeting_id) = 'closed'
        AND NOT ((SELECT source FROM mtg_minutes WHERE id = OLD.minutes_id) = 'ai' AND (SELECT accepted_at FROM mtg_minutes WHERE id = OLD.minutes_id) IS NULL) -- the same states the insert trigger below needs, so a request is marked replaced only when a new one can follow
        AND EXISTS (SELECT 1 FROM mtg_minutes_rules r JOIN mtg_meetings m ON m.society_id = r.society_id AND m.meeting_type = r.meeting_type WHERE m.id = OLD.meeting_id AND r.sign_roles IS NOT NULL AND r.sign_threshold IS NOT NULL
          AND r.sign_threshold > (SELECT COUNT(*) FROM mtg_msign_rows sr WHERE sr.request_id = OLD.id AND sr.action = 'sign'
                                   AND EXISTS (SELECT 1 FROM mtg_people p WHERE p.meeting_id = OLD.meeting_id AND p.email = sr.person AND instr(r.sign_roles, '"' || p.role || '"') > 0)))))
  OR OLD.superseded_at IS NOT NULL
  OR NEW.id <> OLD.id OR NEW.society_id <> OLD.society_id OR NEW.meeting_id <> OLD.meeting_id OR NEW.minutes_id <> OLD.minutes_id OR NEW.title <> OLD.title OR NEW.fingerprint <> OLD.fingerprint
  OR NEW.threshold <> OLD.threshold OR NEW.signer_count <> OLD.signer_count OR NEW.deadline_at <> OLD.deadline_at OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at OR NEW.text_version <> OLD.text_version
  OR (NEW.superseded_at IS NOT NULL AND (NEW.row_count <> OLD.row_count OR NEW.head_hash <> OLD.head_hash OR NEW.status <> OLD.status))
  OR (NEW.superseded_at IS NULL AND NEW.row_count <> OLD.row_count + 1)
BEGIN SELECT RAISE(ABORT, 'a signing request is immutable once final or replaced; it only takes the next row or is replaced'); END;

-- 0030's trigger, plus one thing: a FINAL request that has been replaced no longer blocks a new request.
DROP TRIGGER trg_mtg_msign_requests_insert;
CREATE TRIGGER trg_mtg_msign_requests_insert BEFORE INSERT ON mtg_msign_requests
WHEN NEW.status <> 'OPEN' OR NEW.row_count <> 0
  OR EXISTS (SELECT 1 FROM mtg_msign_requests WHERE minutes_id = NEW.minutes_id AND status = 'FINAL' AND superseded_at IS NULL)
  OR NEW.text_version <> COALESCE((SELECT v FROM mtg_minutes_versions WHERE meeting_id = NEW.meeting_id), 0)
  OR (SELECT status FROM mtg_minutes WHERE id = NEW.minutes_id) <> 'draft'
  OR NEW.fingerprint <> (SELECT fingerprint FROM mtg_minutes WHERE id = NEW.minutes_id)
  OR (SELECT version FROM mtg_minutes WHERE id = NEW.minutes_id) <> (SELECT MAX(version) FROM mtg_minutes WHERE meeting_id = NEW.meeting_id)
  OR (SELECT meeting_id FROM mtg_minutes WHERE id = NEW.minutes_id) <> NEW.meeting_id
  OR (SELECT status FROM mtg_meetings WHERE id = NEW.meeting_id) <> 'closed'
  OR (SELECT source FROM mtg_minutes WHERE id = NEW.minutes_id) = 'ai' AND (SELECT accepted_at FROM mtg_minutes WHERE id = NEW.minutes_id) IS NULL
  OR NOT EXISTS (SELECT 1 FROM mtg_minutes_rules r JOIN mtg_meetings m ON m.society_id = r.society_id AND m.meeting_type = r.meeting_type WHERE m.id = NEW.meeting_id AND r.sign_roles IS NOT NULL AND r.sign_threshold = NEW.threshold)
BEGIN SELECT RAISE(ABORT, 'a request needs the newest draft of a closed meeting as it is now, a rule that asks for signing, and minutes that are not yet approved'); END;
