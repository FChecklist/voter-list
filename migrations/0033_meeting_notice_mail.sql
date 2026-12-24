-- One claim per person per notice version, taken just before the notice e-mail is handed to the mail provider,
-- so two presses of the button can never send the same person the same notice twice. at = 0 means the claim was given back
-- (nothing was sent); a claim older than 10 minutes with no result may be taken again. It holds no name and no e-mail ID.
CREATE TABLE mtg_notice_mail_claims (
  recipient_id INTEGER PRIMARY KEY,  -- no foreign key: erasing a list removes the recipient rows and must not be blocked
  at           INTEGER NOT NULL
);
