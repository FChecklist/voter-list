-- One claim per person per notice version, taken just before the notice email is handed to the mail provider,
-- so two presses of the button do not both send to the same person. A negative time means the claim was given
-- back after an unsuccessful try (it may be tried again); a claim older than 10 minutes with no result may be
-- taken again. In the rare case that the provider accepted a message but did not answer in time, a person can
-- receive the notice twice. The table holds no name and no email address.
CREATE TABLE mtg_notice_mail_claims (
  recipient_id INTEGER PRIMARY KEY,  -- no foreign key: erasing a list removes the recipient rows and must not be blocked
  at           INTEGER NOT NULL
);
