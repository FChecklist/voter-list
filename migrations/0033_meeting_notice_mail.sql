-- One claim per person per notice version, taken just before the notice e-mail is handed to the mail provider,
-- so two presses of the button can never send the same person the same notice twice. A claim is given back
-- only when the day's e-mail allowance was full and nothing was sent. It holds no name and no e-mail ID.
CREATE TABLE mtg_notice_mail_claims (
  recipient_id INTEGER PRIMARY KEY REFERENCES mtg_notice_recipients(id),
  at           INTEGER NOT NULL
);
