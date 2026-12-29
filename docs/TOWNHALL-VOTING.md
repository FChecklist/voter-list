# Secret voting by emailed link

Project TOWNHALL. Change CHG-TOWNHALL-20261229-SECRETVOTING (29 Dec 2026). **Not deployed.** Meeting votes answer only when `MEETINGS_ENABLED` is `1`; election votes only when `ELECTIONS_ENABLED` is `1`. Neither switch is changed by this work.

## The steps

1. Every voter has an email ID. A record cannot be stored, approved or published without one.
2. Attendance: the team emails each voter their own attendance link. For an online session the voter marks themselves present. At a venue the team marks them, by name or by the ID in their link.
3. The Organizer opens `/poll/` from the meeting or election and sets **voting from** and **voting to** (date and time). There is no other time limit.
4. The Organizer asks for a code by email and types it. Voting is now open and cannot be changed.
5. Each home that is on the final voter list, may vote and is marked present gets one link. Where a home has more than one authorized voter, the one whose attendance is marked first gets it and the others cannot vote; the log and the signed trail record who was marked, when, by whom and who was left out. Voters marked present later can be sent theirs while voting is open.
6. The voter chooses (yes, no or abstain for each agenda point; candidates for each post), reviews, passes three checks and submits. It cannot be changed.
7. A confirmation email goes without the choices, with a link to a PDF of the ballot. The link works for 24 hours.
8. The list of who was allowed to vote, and after voting ends the result, are on the public page `/results/` (linked in each voting email). The software adds up the ballots.

## How the vote stays secret

- One table records which flat has voted. Another holds the ballots: a random ID, the question, a weight and the sealed choice. They share no column that leads from a flat to a ballot, and ballots carry no time.
- Nothing is added up before voting ends.
- Figures are published however few vote, so with very few votes, or when all vote the same way, the totals can show how a home voted. With unequal weights and 3 or more votes, if too few of the homes that voted share a weight, only the outcome is published. Someone with direct access to the database and the server secret could still read a ballot whose weight belongs to one flat only.
- A vote is cancelled when its meeting or election is cancelled or its notice changes.
- The PDF is sealed with a key that exists only in the voter's link. It carries no name, flat or email ID.

## The log

`activity_log` holds date and time, the transaction, email ID, IP address and result code for every change and every email. It never holds what was sent. The Organizer downloads it from `/poll/`.

## Earlier ways of voting

The named open vote, the typed show of hands, code sign-in ballots, paper ballots and typed paper totals are refused. Their code and records are kept.

## Before it can be switched on

1. Apply migrations `0033_voter_email_required.sql` and `0034_secret_voting.sql`, then deploy the code.
2. Set the daily email allowance high enough: each allowed voter needs an attendance email, a voting link and a confirmation.
3. Set the switch for the product.

A ballot copy is deleted on the first ballot request or daily housekeeping after its 24 hours; it cannot be opened after 24 hours in any case.

## Not built

- Proxy votes are not carried into voting by link.
- A meeting result from a link vote is published at its own address; it is not yet copied into the minutes.
- The PDF prints Latin letters only.
- Pay-the-difference charging.
