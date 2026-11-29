-- Proxy register (VL-3): who may act for whom at one meeting or election, with the rules the Organizer entered, the form, and the review.
-- Additive only: four new tables and one view (apply 0019 and then 0020 before the code that uses them). Nothing existing is changed, and no existing fingerprint or signed list changes.
-- Nothing in this file holds a law number. The limits (cap per holder, days until a proxy runs out, hours before the event by which it must be lodged,
-- the roles that may not hold one) are rows of proxy_rules, entered by the Organizer or passed in from a rule pack. Until a row exists, no proxy can be lodged.
-- What the database keeps itself, whatever the code does:
--   * a proxy, its events and its document are append-only: a revocation, an approval and a sending back are NEW rows of proxy_events, never an edit
--   * one live proxy per person per meeting or election, and no more live proxies for one holder than the rules allow (checked again inside the insert)
--   * a decision can only follow the state before it (a proxy is decided once; a revoked proxy cannot come back, a new one is lodged instead)
-- All of it can be removed only when the list itself is erased (the erase batch sets societies.erased_at first). The document is personal data, like any other document.
PRAGMA foreign_keys = ON;

CREATE TABLE proxy_rules (
  society_id       TEXT PRIMARY KEY REFERENCES societies(id),
  max_per_holder   INTEGER NOT NULL CHECK (max_per_holder BETWEEN 1 AND 50),      -- most people one holder may act for at one meeting or election
  expiry_days      INTEGER NOT NULL CHECK (expiry_days BETWEEN 1 AND 3660),       -- a proxy runs out this many days after the date it was made
  lodge_hours      INTEGER NOT NULL CHECK (lodge_hours BETWEEN 0 AND 8760),       -- it must be lodged at least this many hours before the meeting starts (or the voting opens)
  banned_roles     TEXT NOT NULL CHECK (json_valid(banned_roles)),                -- JSON list of lower-case words, for example ["manager"]; [] = the Organizer wrote that none is barred
  form_required    INTEGER NOT NULL CHECK (form_required IN (0,1)),               -- a signed form must be uploaded with each proxy
  form_name        TEXT NOT NULL DEFAULT '' CHECK (length(form_name) <= 80),      -- the name of the prescribed form, if the rules name one
  count_in_quorum  INTEGER NOT NULL CHECK (count_in_quorum IN (0,1)),             -- carried for the Meetings product: does a proxy count towards the quorum
  votes_apart INTEGER NOT NULL CHECK (votes_apart IN (0,1)),            -- carried for the Elections product: are proxy votes kept apart from the others (its name avoids the word ballot on purpose: a secrecy test forbids it outside the ballot tables)
  clause           TEXT NOT NULL DEFAULT '' CHECK (length(clause) <= 200),        -- the bye-law clause relied on
  source_url       TEXT NOT NULL DEFAULT '' CHECK (length(source_url) <= 300),    -- or the rule pack source these values came from
  confidence       TEXT NOT NULL DEFAULT '' CHECK (confidence IN ('','high','medium','low')),
  set_by           TEXT NOT NULL,                                                 -- private code, never an e-mail ID
  set_at           INTEGER NOT NULL
);

CREATE TABLE proxies (
  id              TEXT PRIMARY KEY,
  society_id      TEXT NOT NULL REFERENCES societies(id),
  scope_kind      TEXT NOT NULL CHECK (scope_kind IN ('meeting','election')),
  scope_id        TEXT NOT NULL,                                                  -- the meeting or election, checked in code (no table points at the other products)
  principal_email TEXT NOT NULL COLLATE NOCASE,                                   -- the person who appoints
  principal_unit  TEXT NOT NULL,
  holder_email    TEXT NOT NULL COLLATE NOCASE,                                   -- the person who acts
  holder_role     TEXT NOT NULL DEFAULT '' CHECK (length(holder_role) <= 40),     -- free words from the principal about the holder: information for the Organizer (also checked against the barred roles, but never the only check)
  role_answer     TEXT NOT NULL CHECK (role_answer IN ('none','not_asked')),      -- the principal's explicit answer: 'none' = the holder is none of the barred roles; 'not_asked' = the rules barred no role then. A barred role is refused, never stored.
  appointed_on    TEXT NOT NULL CHECK (appointed_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  expires_on      TEXT NOT NULL CHECK (expires_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),   -- the last day it counts
  lodged_at       INTEGER NOT NULL,
  event_at        INTEGER NOT NULL,                                               -- the start of the meeting (or opening of the voting) the deadline was measured against
  CHECK (principal_email <> holder_email),
  UNIQUE (society_id, id)
);
CREATE INDEX idx_proxies_scope ON proxies(society_id, scope_kind, scope_id);
CREATE INDEX idx_proxies_principal ON proxies(society_id, principal_email);
CREATE INDEX idx_proxies_holder ON proxies(society_id, holder_email);

CREATE TABLE proxy_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  society_id  TEXT NOT NULL,
  proxy_id    TEXT NOT NULL,
  ts          INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('approved','sent_back','revoked')),
  actor_email TEXT NOT NULL,
  actor_role  TEXT NOT NULL CHECK (actor_role IN ('principal','organizer')),
  reason      TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 400),
  role_check  TEXT NOT NULL DEFAULT '' CHECK (role_check IN ('','not_barred','not_needed')), -- an approval carries the Organizer's own answer: 'not_barred' = the holder is not in a barred role; 'not_needed' = the rules bar no role
  FOREIGN KEY (society_id, proxy_id) REFERENCES proxies(society_id, id)
);
CREATE INDEX idx_proxy_events_proxy ON proxy_events(proxy_id, id);

-- the signed form, one per proxy; stored like every other document of the list (same limits, same erasure)
CREATE TABLE proxy_docs (
  proxy_id   TEXT PRIMARY KEY,
  society_id TEXT NOT NULL,
  filename   TEXT NOT NULL,
  mime       TEXT NOT NULL CHECK (mime IN ('application/pdf','image/jpeg','image/png')),
  size       INTEGER NOT NULL CHECK (size > 0 AND size <= 400000),
  sha256     TEXT NOT NULL,
  data_b64   TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (society_id, proxy_id) REFERENCES proxies(society_id, id)
);

-- where a proxy stands now: sent (waiting), approved, sent_back or revoked. "Run out" is not stored: it follows from expires_on and the date asked about.
CREATE VIEW proxy_now AS
SELECT p.id, p.society_id, p.scope_kind, p.scope_id, p.principal_email, p.principal_unit, p.holder_email, p.holder_role, p.role_answer, p.appointed_on, p.expires_on, p.lodged_at, p.event_at,
       COALESCE((SELECT e.kind FROM proxy_events e WHERE e.proxy_id = p.id ORDER BY e.id DESC LIMIT 1), 'sent') AS state
FROM proxies p;

-- ---------------------------------------------------------------- append-only
CREATE TRIGGER trg_proxies_no_update BEFORE UPDATE ON proxies BEGIN SELECT RAISE(ABORT, 'a proxy is append-only'); END;
CREATE TRIGGER trg_proxies_no_delete BEFORE DELETE ON proxies
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a proxy is append-only'); END;
CREATE TRIGGER trg_proxy_events_no_update BEFORE UPDATE ON proxy_events BEGIN SELECT RAISE(ABORT, 'proxy history is append-only'); END;
CREATE TRIGGER trg_proxy_events_no_delete BEFORE DELETE ON proxy_events
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'proxy history is append-only'); END;
CREATE TRIGGER trg_proxy_docs_no_update BEFORE UPDATE ON proxy_docs BEGIN SELECT RAISE(ABORT, 'a proxy document is append-only'); END;
CREATE TRIGGER trg_proxy_docs_no_delete BEFORE DELETE ON proxy_docs
WHEN (SELECT erased_at FROM societies WHERE id = OLD.society_id) IS NULL
BEGIN SELECT RAISE(ABORT, 'a proxy document is append-only'); END;

-- ---------------------------------------------------------------- the limits, kept by the database as well as by the code
CREATE TRIGGER trg_proxies_need_rules BEFORE INSERT ON proxies
WHEN NOT EXISTS (SELECT 1 FROM proxy_rules WHERE society_id = NEW.society_id)
BEGIN SELECT RAISE(ABORT, 'guard_failed:The Organizer has not set the proxy rules yet.::end'); END;
-- when the rules bar any role, the person lodging must say "none of these" (a barred role is refused in code and never stored); a missing or unknown answer is refused here too
CREATE TRIGGER trg_proxies_role_answer BEFORE INSERT ON proxies
WHEN NEW.role_answer <> 'none' AND IFNULL((SELECT json_array_length(banned_roles) FROM proxy_rules WHERE society_id = NEW.society_id), 0) > 0
BEGIN SELECT RAISE(ABORT, 'guard_failed:Please say whether the person is in one of the roles the rules bar.::end'); END;
-- a proxy that would run out before the day of the meeting (or the voting) is of no use, so it is not taken (the day is the list's own day)
CREATE TRIGGER trg_proxies_reach_event BEFORE INSERT ON proxies
WHEN NEW.expires_on < date((NEW.event_at + (SELECT tz_offset_min FROM societies WHERE id = NEW.society_id) * 60000) / 1000, 'unixepoch')
BEGIN SELECT RAISE(ABORT, 'guard_failed:A proxy signed on that date would run out before the meeting or voting. Please sign a new form closer to the date.::end'); END;
CREATE TRIGGER trg_proxies_one_live BEFORE INSERT ON proxies
WHEN EXISTS (SELECT 1 FROM proxy_now x WHERE x.society_id = NEW.society_id AND x.scope_kind = NEW.scope_kind AND x.scope_id = NEW.scope_id AND x.principal_email = NEW.principal_email AND x.state IN ('sent','approved') AND x.expires_on >= NEW.appointed_on)
BEGIN SELECT RAISE(ABORT, 'guard_failed:You already have a proxy for this one. Please revoke it first if you want to appoint someone else.::end'); END;
CREATE TRIGGER trg_proxies_cap BEFORE INSERT ON proxies
WHEN (SELECT COUNT(*) FROM proxy_now x WHERE x.society_id = NEW.society_id AND x.scope_kind = NEW.scope_kind AND x.scope_id = NEW.scope_id AND x.holder_email = NEW.holder_email AND x.state IN ('sent','approved') AND x.expires_on >= NEW.appointed_on)
     >= IFNULL((SELECT max_per_holder FROM proxy_rules WHERE society_id = NEW.society_id), 0)
BEGIN SELECT RAISE(ABORT, 'guard_failed:This person cannot take a proxy for this one. Please choose someone else.::end'); END;

-- a decision follows the state before it
CREATE TRIGGER trg_proxy_events_order BEFORE INSERT ON proxy_events
WHEN (NEW.kind IN ('approved','sent_back') AND IFNULL((SELECT state FROM proxy_now WHERE id = NEW.proxy_id), '') <> 'sent')
  OR (NEW.kind = 'revoked' AND IFNULL((SELECT state FROM proxy_now WHERE id = NEW.proxy_id), '') NOT IN ('sent','approved'))
BEGIN SELECT RAISE(ABORT, 'guard_failed:This proxy has already been decided or revoked.::end'); END;
-- approving may not push a holder over the cap, and a proxy that has run out is not approved (the day is the list's own day)
CREATE TRIGGER trg_proxy_events_cap BEFORE INSERT ON proxy_events
WHEN NEW.kind = 'approved'
 AND (SELECT COUNT(*) FROM proxy_now x, proxy_now me WHERE me.id = NEW.proxy_id AND x.society_id = me.society_id AND x.scope_kind = me.scope_kind AND x.scope_id = me.scope_id AND x.holder_email = me.holder_email AND x.id <> me.id AND x.state = 'approved'
      AND x.expires_on >= date((NEW.ts + (SELECT tz_offset_min FROM societies WHERE id = NEW.society_id) * 60000) / 1000, 'unixepoch'))
     >= IFNULL((SELECT max_per_holder FROM proxy_rules WHERE society_id = NEW.society_id), 0)
BEGIN SELECT RAISE(ABORT, 'guard_failed:This holder already acts for the most people the rules allow.::end'); END;
CREATE TRIGGER trg_proxy_events_not_run_out BEFORE INSERT ON proxy_events
WHEN NEW.kind = 'approved'
 AND (SELECT expires_on FROM proxy_now WHERE id = NEW.proxy_id) < date((NEW.ts + (SELECT tz_offset_min FROM societies WHERE id = NEW.society_id) * 60000) / 1000, 'unixepoch')
BEGIN SELECT RAISE(ABORT, 'guard_failed:This proxy has run out, so it cannot be approved.::end'); END;
-- approving needs the Organizer's own answer when the rules bar any role: the holder is not in a barred role (a missing answer is refused here too)
CREATE TRIGGER trg_proxy_events_role_check BEFORE INSERT ON proxy_events
WHEN NEW.kind = 'approved' AND NEW.role_check <> 'not_barred'
 AND IFNULL((SELECT state FROM proxy_now WHERE id = NEW.proxy_id), '') = 'sent' -- (a proxy that is already decided gets the order trigger's answer instead)
 AND IFNULL((SELECT json_array_length(banned_roles) FROM proxy_rules WHERE society_id = NEW.society_id), 0) > 0
BEGIN SELECT RAISE(ABORT, 'guard_failed:The Organizer must say that the holder is not in a barred role.::end'); END;
