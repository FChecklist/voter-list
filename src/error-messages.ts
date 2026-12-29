// Every error or status message the attendance pages can show, and every other text the server builds for them (the session modes, the reasons a
// sheet row is left out, the country names). One list, used by the server (src/attendance.ts) and by the Hindi and wording tests.
// A text built here is shown on pages that have a language button, so each one has a Hindi line in public/assets/lang/hi.js (a test checks it).
// No Hindi line is written for a consent notice (the owner's rule), and none of these texts is one.
export const ERR = {
  notFound: "Not found.",
  teamMarks: "Attendance is marked by the Organizer or the team. Please ask them.",
  organizerOnly: "Only the Organizer can do this.",
  markReason: "Please write why the mark is taken off.",
  markVoted: "Voting has been opened on this attendance. A mark can no longer be taken off.",
  notMarked: "That person is not marked present.",
  erased: "This list has been closed and its details erased.",
  badTitle: "Please type a title of 2 to 80 letters.",
  badMode: "Please choose how people are checked: in person, online or offline.",
  badTime: "Please pick the date and time again.",
  closed: "This session is closed. Nobody can be marked now.",
  personNotOnList: "This person is not on the list for this session.",
  alreadyPresent: "This person is already marked present.",
  onePerEmail: "This email address has already marked one person present in this session. An email address counts as one person, even on more than one unit. To mark someone else, ask the Organizer or a co-organizer.", // at most 200 letters: a guard keeps no more
  closedMeanwhile: "This session was closed at the same moment.",
  alreadyClosed: "This session is already closed.",
  notOnline: "This session is not online. Please ask the Organizer or a co-organizer to mark you present.",
  tooEarly: "This session has not started yet. Please try again 15 minutes before it starts.",
  tooLate: "This session ended more than 12 hours ago. Please ask the Organizer or a co-organizer to mark you present.",
  emailNotOnList: "This email address is not on the list for this session.",
  whichOne: "This email address is on the list more than once. Please say which one.",
  notOrganizer: "New lists are started by Organizers that Townhall Records has set up. Please ask us to add the email address, and you can begin right away.",
  badFormat: "Choose an Excel file, a CSV file or paste the list.",
  badListName: "Please type a name for this list, 2 to 80 letters.",
  badFile: "That file could not be read.",
  nothingNew: "There is nothing to bring in: every row had a problem.",
  tooMany: "A list can hold up to 6000 people.",
  tooManyLists: "One person can organize up to 10 lists here.",
} as const;

/** How a session is checked, as the server words it (`modeText` in every session view). */
export const MODE_WORDS = { in_person: "In person", online: "Online", offline: "Offline" } as const;

/** Why a row of an uploaded sheet is left out, as the server words it (`why` in the preview). */
export const ROSTER_WHY = {
  noEmail: "No email address, or the email address is not valid. The email address is how a person is verified.",
  noUnit: "No Unit / House / Member ID.",
  badUnit: "The Unit / House / Member ID looks wrong (for example a mobile number or an email address).",
  noName: "No name, or the name is too long.",
  duplicate: "The same ID and email address appear earlier.",
} as const;

/** Countries a roster may name, with minutes from UTC. */
export const COUNTRY_TZ: Record<string, number> = { "United States": -300, India: 330, Bangladesh: 360, Bhutan: 360, Nepal: 345, "Sri Lanka": 330, Singapore: 480, "United Arab Emirates": 240, "United Kingdom": 0 };
export const badCountry = (countries: string[]) => `Please choose a country from the list: ${countries.join(", ")}.`;

/** The messages of the sheet reader (src/importer.ts, src/xlsx.ts, src/csv.ts) that reach the upload form. Any other fault while reading a sheet shows ERR.badFile instead. */
/** The refusals of the work limits of one Excel file (src/xlsx.ts LIMITS). Added in 0.10.0; each has a Hindi line (a block of lines for a native reader is in public/assets/lang/hi.js). */
export const LIMIT_ERRORS: readonly string[] = [
  "This Excel file has more than 400,000 cells. Please split the list.", "This Excel file has more than 100,000 rows. Please split the list.", "This Excel file has more than 400,000 shared strings. Please split the list.",
  "This Excel file has more than 65,000 cell styles. Please save it again without the extra formatting.", "This Excel file has more than 1,000 number formats. Please save it again without the extra formatting.",
  "A row has more than 1,000 columns. Please remove the extra columns.",
];
export const UPLOAD_ERRORS: readonly string[] = [
  "We could not find the heading row. The first column should be called 'Unit / House / Member ID' (or 'ID'). Please use the template.",
  "The Excel file is empty.", "There is nothing to read. Please choose a file or paste the list.", "The heading row was found but there are no people below it.",
  "More than 6000 rows. Please split the list.",
  "This does not look like an Excel (.xlsx) file.", "This Excel file has too many parts.", "The Excel file is damaged.", "This Excel file expands to an unreasonable size.",
  "This Excel file uses a compression this reader does not know.", "This Excel file is larger than 8 MB. Please split the list.", "The first sheet of the Excel file could not be found.",
  "This file is larger than 3 MB. Please split the list.", "A quotation mark was opened and never closed. Please check the file.",
  ...LIMIT_ERRORS,
];
const rowsText = (rows: number[]) => { const shown = rows.slice(0, 10).join(", "), more = rows.length - 10; return `${rows.length === 1 ? "Row" : "Rows"} ${shown}${more > 0 ? ` and ${more} more` : ""}`; };
/** The plain words for the columns that decide a person's rights, as the sheet's headings say them. */
export const RIGHT_WORDS: Record<string, string> = { voter: "Authorized to vote", weight: "Weight", attend: "Allowed to attend", vote: "Allowed to vote", dues: "Dues paid on", reason: "Reason (if not allowed to vote)" };
/**
 * Why a real upload is refused because a column that decides a person's rights was lost, unreadable or in conflict, or null. Rows and headings only: never a name or an address.
 * The real upload does not go ahead (nothing is stored); the check (dry run) says the same under `wouldRefuse`. These sentences name rows, so they are shown in English whatever the page language.
 */
export const rightsRefusal = (c: { fields: string[]; headings: Array<{ field: string; names: string[]; pastLimit?: true }>; unreadable: Array<{ field: string; rows: number[] }>; contradictions: number[]; conflicts: number[]; conflictFields?: string[] }): string | null => {
  const parts: string[] = [];
  for (const h of c.headings) if (h.pastLimit) parts.push(`A column headed '${h.names[0]}' ('${RIGHT_WORDS[h.field]}') is past the 61st column, where nothing is read. Please move it nearer the left.`); else parts.push(`Two columns are headed like '${RIGHT_WORDS[h.field]}' (${h.names.map((n) => `'${n}'`).join(", ")}), and it is not clear which one counts. Please keep one of them.`);
  if (c.conflicts.length) parts.push(`${rowsText(c.conflicts)} ${c.conflicts.length === 1 ? "is" : "are"} the same person with different answers in ${(c.conflictFields?.length ? c.conflictFields : c.fields).map((f) => `'${RIGHT_WORDS[f]}'`).join(", ")}. Please keep one row for each person, or make the rows agree.`);
  for (const u of c.unreadable) parts.push(`The '${RIGHT_WORDS[u.field]}' column must hold a value that can be read. ${rowsText(u.rows)} ${u.rows.length === 1 ? "holds" : "hold"} something that cannot be used (a value that is not understood, an error, a formula with no saved result, or a value over 200 characters). Please correct ${u.rows.length === 1 ? "it" : "them"}.`);
  if (c.contradictions.length) parts.push(`${rowsText(c.contradictions)} give${c.contradictions.length === 1 ? "s" : ""} a reason for not voting, but the sheet also says the person may vote. Please make the two agree.`);
  return parts.length ? `${parts.join(" ")} Nothing was uploaded.` : null;
};
/** The message src/lists.ts builds when a title, a place or a list name holds a phone number or an email address (`noContactDetails`), for the three words the attendance code gives it. */
export const NO_CONTACT: readonly string[] = ["the title", "the place", "the name"].map((what) => `Please do not write mobile numbers or email addresses in ${what}.`);

/** Messages from the shared sign-in and request code (auth, handler, store, audit) that these pages also show. The handler builds the last two itself (a failure on our side, and a fixed record). */
const SHARED = [
  "Too many tries. Please wait a little and try again.", "Please complete the small safety check first, then ask for the code.", "The safety box did not pass. Please try it once more.",
  "Email is not set up on this server yet.", "Email is taking a short rest. Please try again a little later, or tomorrow.", "The email could not be sent. Please try again in a few minutes.",
  "Please type a proper email address.", "That code is not right, or it has expired. Please ask for a new one.", "This role cannot do this. Please ask the Organizer.",
  "Please sign in.", "This link is not valid.", "Please sign in with the code sent to the email address.", "That email address could not be read.",
  "This request was not made by the Voter List page.", "This request came from another site.", "That is too large.", "The request could not be read.",
  "Several codes were sent to this email address already. Please check the inbox (and the spam folder), or try again in an hour.", "This email address has had all its codes for today. Please try again tomorrow.",
  "Someone else changed this at the same moment. Please look again and try once more.", "Many people are saving at the same moment. Nothing was lost; please try again in a few seconds.",
  "Something went wrong on our side. Nothing was lost; please try again.", "That record is fixed and cannot be changed.",
];
/** Messages and toasts written in the page scripts themselves. */
const PAGE = [
  "This list has been closed. Nothing can be marked here.", "Marked present.", "Already marked present.", "Session created.", "Session closed.", "The list is ready.",
  "This page could not be opened just now. Nothing was changed. Please try again.",
];
/** The country message as it appears with the real country list (the one template string). */
export const ERROR_MESSAGES: readonly string[] = [...Object.values(ERR), ...SHARED, ...PAGE, ...UPLOAD_ERRORS, ...NO_CONTACT, badCountry(Object.keys(COUNTRY_TZ))];

/** Everything the server words for these pages: the messages above, the session modes, the reasons a sheet row is left out and the country names. Each has a Hindi line. */
export const SERVER_TEXTS: readonly string[] = [...new Set([...ERROR_MESSAGES, ...Object.values(MODE_WORDS), ...Object.values(ROSTER_WHY), ...Object.keys(COUNTRY_TZ)])];
