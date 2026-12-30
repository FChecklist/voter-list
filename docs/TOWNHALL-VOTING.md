# Secret voting by emailed link

Project TOWNHALL. Change CHG-TOWNHALL-20261229-SECRETVOTING (29 Dec 2026). **Not deployed.** Meeting votes answer only when `MEETINGS_ENABLED` is `1`; election votes only when `ELECTIONS_ENABLED` is `1`. Neither switch is changed by this work.

## The steps

1. Every voter has an email ID. A record cannot be stored, approved or published without one.
2. Attendance: only the Organizer and the team the Organizer authorizes mark it, for online meetings too. Each voter can be emailed a link with an ID the team reads. The Organizer can take a mark off again until voting is opened.
3. The Organizer opens `/poll/` from the meeting or election and sets **voting from** and **voting to** (date and time). There is no other time limit. The Organizer then **publishes the attendance** to members; voting cannot be opened before that.
4. The Organizer asks for a code by email and types it. Voting is now open and cannot be changed.
5. Each home that is on the final voter list, may vote and is marked present gets one link. Where a home has more than one authorized voter, the one whose attendance is marked first gets it and the others cannot vote; the log and the signed trail record who was marked, when, by whom and who was left out. Voters marked present later can be sent theirs while voting is open.
6. The voter chooses (yes, no or abstain for each agenda point; candidates for each post), reviews, passes three checks and submits. It cannot be changed.
7. A confirmation email goes without the choices, with a link to a PDF of the ballot. The link works for 24 hours.
8. The result, with no voter data, is for members only: on the members' page through the personal link. `/results/` (linked in each voting email) shows it to the signed-in team and sends anyone else to the members' page. The software adds up the ballots.

## What members see

At `/published/#list=<list>` a member, the Organizer or a co-organizer types their email ID and is sent a personal link (30 days). Through it:

- the voter list: flat, weight, verified voter, verified by, verified date and time, email ID as `*****` with its last 4 characters and domain (none of them when 4 or fewer);
- the attendance of each vote whose attendance is published, yes and no. It follows the marks until voting opens and is frozen then; a later mark is shown as later;
- after voting closes, whether each flat voted and when, never what it chose. This is left out, with one sentence saying why, when the figures could show how a unit voted: on any point or post fewer than 3 voted, an option has 100% or every option 0%, or with unequal weights some voter's choice (a blank one too) or option can be worked out, or more than 7 voted, or there are too many combinations to check. Unequal weights: the weight of those who voted is then left out too. Percentages are always published;
- the result, and totals of flats and weight on the list, attended and voted.

Each can be downloaded as a PDF that names the email ID it was downloaded with; each download is logged. IP addresses are never published. The ballot copy carries no email ID.

## How the vote stays secret

- One table records which flat has voted. Another holds the ballots: a random ID, the question, a weight and the sealed choice. They share no column that leads from a flat to a ballot, and ballots carry no time.
- Nothing is added up before voting ends.
- Figures are published however few vote, so with very few votes, or when all vote the same way, the totals can show how a home voted. With unequal weights, percentages are published even where only one home has a weight. Someone with direct access to the database and the server secret could still read a ballot whose weight belongs to one flat only.
- A vote is cancelled when its meeting or election is cancelled or its notice changes.
- The PDF is sealed with a key that exists only in the voter's link. It carries no name, flat or email ID.

## What the Organizer decides, before voting opens

Who is a voter (approve, add, remove, authorize on the voter list; for an election, a voter added after its notice is published on a new final list and then added on `/poll/`, and is emailed), the weight of each home (on the list, or for one vote on `/poll/`), proxies (who votes for which home), who votes (first marked present unless chosen otherwise, a named voter, a proxy, or nobody) and who is present (mark, or take the mark off). Each change is logged.

What the software does when the Organizer has not decided: a home with one person has that person authorized; a home with no weight counts 1; the voting rule and dues check the Organizer chose leave people out; among several authorized voters the first marked present votes; a meeting needs the quorum the Organizer set.

## The free plan

Voting links, attendance emails and agenda emails go out 4 at a time; the page shows what is sent and what is waiting, and nobody is mailed twice. With the default daily allowance (80 emails, 60 for voters) 30 voting links go a day, with room for their confirmations and sign-in codes: a vote open one day fits about 30 homes, and each further day of voting adds about 30. Attendance and agenda emails go at most 15 a day each and are not needed, because the team marks attendance.

## The log

`activity_log` holds date and time, the transaction, email ID, IP address and result code for every change and every email. It never holds what was sent. The Organizer downloads it from `/poll/`.

## Earlier ways of voting

The named open vote, the typed show of hands, code sign-in ballots, paper ballots and typed paper totals are refused. Their code and records are kept.

## Before it can be switched on

1. Apply migrations `0033_voter_email_required.sql` and `0034_secret_voting.sql`, then deploy the code.
2. Set the daily email allowance high enough: each allowed voter needs an attendance email, a voting link and a confirmation.
3. Set the switch for the product.

A ballot copy cannot be opened after 24 hours. It is deleted by the timer in `cron/ballot-purge` once that is created (a free scheduled Worker bound to the same database), and until then on the next ballot request or daily housekeeping.

## Member types (30 Dec 2026, migration 0035)

The list team records each person's type and the proof seen on the Organizer page. Among the people of one home marked present when voting opens: a court's proxy votes; otherwise the first marked, except that the first owner goes before a proxy. A type the Organizer does not let vote is passed over, also when the Organizer picked that person. Once types are limited, a person with no checked type is passed over too. A proxy entry counts only for its own meeting or election, up to its last day, and until it is canceled. A court's proxy and the first owner go before a proxy picked by hand. When the Organizer names a person with no checked type while some types may only attend, the Organizer gives the type (and for a proxy who appointed); that is the Organizer's decision for this vote. Opening lists every unit with no voter or with a named person who does not get the vote, and asks for a confirmation. A proxy canceled or run out after opening stops an unused link. These rules apply to voting by emailed link only.

## Not built

- The proxy register (forms lodged by voters) is not read by link voting: the Organizer records who votes for which home.
- A meeting result from a link vote is published at its own address; it is not yet copied into the minutes.
- The PDF prints Latin letters only.
- Pay-the-difference charging.
