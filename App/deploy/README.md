# ETCC Membership Manager — setup, metrics and deployment

Membership dashboard and reports for the East Tennessee Corvette Club. Built like the
CarShow app: one self-contained HTML bundle for the UI, and a few PHP files that put it
behind a password and store the member data on the server.

Live location: **https://etccapps.com/apps/membershipmanager/**

> **The Reports tab was removed on 2026-10-19 at the owner's request.** Tabs are now Dashboard, Monthly Meeting and Members; **importing lives in the hamburger menu → Developer → Import members** (the Import tab and its menu item were removed on 2026-10-19). Sections below
> that mention "Reports" describe the retired tab (status, type, tenure, geography, renewals, history, households, long-serving/anniversaries and
> data-quality reports). The code is intact in git at commit `dcceb7c` and earlier; the metric functions in `App/src/reports.js` are still used by the
> dashboard and Monthly Meeting. Filters by status/type/place now live only on the Members tab.

## How it works

- **Browser** (`App/src/*.js` → `node App/build.js` → `App/ETCCMembership.html`):
  `csvimport.js` reads and validates the ClubExpress CSV *locally*, `reports.js` holds every
  metric, `charts.js` draws SVG charts, `app.js` is the UI. The bundle contains no member data.
- **Server** (`App/deploy/`, PHP):
  - `index.php` — password gate (`_login.html`), then serves `app-bundle.html` with the
    current roster, import log and saved snapshots injected. Login is throttled (5 wrong
    passwords per IP → 15-minute lockout) and sessions expire after 8 idle hours.
  - `members-import.php` — logged-in JSON API. Receives the cleaned records, **re-validates
    every field**, updates the roster, writes a dated snapshot, logs the batch, and serves
    the "rejected rows" CSV. It needs the session cookie *and* a CSRF token.
  - `lib.php` — atomic JSON writes (temp file + rename, never a half-written file), locking,
    validation, snapshot helpers. `logout.php`. `.htaccess` denies all `.json` files,
    `lib.php`, `secrets.php`, the bundle, and directory listings.
- **Storage** (server only, never in git, never publicly served):
  - `members-data.json` — current roster
  - `member-import-history.json` — one entry per import
  - `data/snapshots/<yyyymmddHHMMSS>.json` — one per **full** import (counts + member keys)
  - `data/batches/<id>-rejected.json` — rows rejected in that import
  - `login-attempts.json` — throttling state

Data is shared and central: every officer who logs in sees the same roster from any device.
Nothing is kept in browser storage.

## Hostinger / subdirectory notes

- Plain PHP + static files; no Node server, database or build step on the server. This
  matches how CarShow and VetteFest run on the same plan.
- Everything is relative (`index.php`, `members-import.php`, `logout.php`, the logo), so it runs
  unchanged under `/apps/membershipmanager/`. There are no client-side nested routes: the
  current tab is kept in the URL hash (`#reports`), so a refresh returns to the same tab.
- On the CarShow site `/apps/` is a server Alias onto the FTP account's own folder. The FTP
  account used here must point at *this app's* folder; confirm the remote directory in the
  FTP client before the first deploy (do not infer it from the URL).
- Only this app's files are uploaded; the script never deletes or overwrites anything else.

## First-time server setup

1. Copy `secrets.example.php` to `secrets.php`, set `$PASSWORD_HASH`
   (`openssl passwd -6 -salt "$(openssl rand -hex 8)" 'the-password'`), and upload it once by hand.
2. Copy `.ftp-credentials.example` to `.ftp-credentials` (gitignored) and fill it in.
3. Deploy (below), log in, open **Import** and import the ClubExpress export.

## Local setup

```
cd App
npm test            # Node only — no PHP needed (all parsing and metrics are in src/*.js)
node build.js       # writes App/ETCCMembership.html and bumps version.json
```

To click through it without a server, build, then serve a folder containing the built HTML with
a small script that calls `window.__membership.ingestMembers(...)`, `ingestImportLog(...)`
and `ingestSnapshots(...)` using the synthetic fixture (`test/fixtures/clubexpress-sample.csv`;
regenerate with `node test/make-fixture.js`). Never use real member data in fixtures.

## Deploying

1. `cd App && npm test && node build.js`
2. `bash deploy/ftp-deploy.sh` (needs `deploy/.ftp-credentials`, or `FTP_HOST`/`FTP_USER`/`FTP_PASS`).
   It uploads code only. It never touches member data, snapshots or `secrets.php`.

**Rollback:** the previous version is in git. Check out the earlier commit, rebuild, redeploy.
Data is separate from code, so a rollback never changes member data.

## Importing from ClubExpress

Use the ClubExpress **Additional Member Data** report CSV. Open **Import**, choose the file.

- The file is parsed in your browser. UTF-8 and Windows-1252 are both handled; quoted fields,
  embedded commas/newlines, ragged rows and blank values are fine.
- **Preview** shows how columns were matched (you can re-map any column; First and Last Name
  are required) and, before anything is saved: **added / updated / unchanged / rejected**
  counts, records flagged for review, and current members missing from the file.
- **Full snapshot vs partial.** Choose *Full snapshot* when the file is the whole club (the
  default if it has ≥80% of the current roster). A full import replaces the roster and is saved
  as a dated point used by history reports. *Partial update* merges only the members in the
  file and is never used for totals over time. **A member missing from a full file is not
  treated as resigned or expired** — it is only reported as "not in this file".
- **Matching.** A person is matched on ClubExpress `member_number` (the stable id). Two people can
  share one number in real exports (seen for spouses); they are kept as separate people and
  flagged. A row with no number is matched on name + ZIP and flagged. An exact repeat of
  another row is rejected as a duplicate. Re-importing the same file changes nothing.
- **Rejected rows** (no name, duplicates) are listed with reasons and can be downloaded as CSV,
  during the preview and afterwards (`Import history`).
- **Not stored:** `login_name`, `date_of_birth`, `spouse_birthday`, `anniversary`, `gender`,
  `pronoun_name` are dropped at import. The original text of the other columns is kept under
  each member's "All columns from the import". ZIP codes and member numbers stay text
  (`007` stays `007`; a 4-digit ZIP gets its leading zero back and is flagged).
- Membership types that lost a dash in the export (`ETCC Only � Couple`) are normalized to
  `ETCC Only - Couple` for grouping; the original is kept.

### Field mapping (ClubExpress column → meaning)

| Column | Used as |
| --- | --- |
| `member_number` | person id |
| `primary_member_number` | household id (a couple shares one) |
| `member_level` | 1 = primary member, 2 = spouse/partner |
| `last_name`, `first_name`, `middle_initial`, `spouse_*` | names |
| `membership_type` | type (Couple, Single, Role, …) |
| `status` | status (the sample export contains only `Active`) |
| `date_joined` | join date |
| `expiration_date`, `last_renewal_date`, `automatic_renewal_opt_in` | renewal data |
| `address1/2`, `city`, `state`, `zip`, `country_name` | geography |
| `primary_email`, `phone`, `cell_phone` | contact |
| `Corvette Year/Model/Color` | vehicle (only present for some members) |

## What the numbers mean

**Units — never mixed in one number.** *People* = one record per person (a couple is 2).
*Households* = **distinct `primary_member_number` values** (owner's decision 2026-11-30, replacing the earlier "singles + couple members ÷ 2" rule): everyone sharing a primary member number is one household, counted as a whole 1, even when only one of its members is in a list. Every count card shows **members/households** (for example 361/217); charts and report tables say which unit they use. There is no People/Households switch.

**Dates and time.** All dates are `YYYY-MM-DD` in **America/New_York**; ranges include both end dates.
*Rolling* periods end today (last month = the day after one month ago through today).
*Completed calendar* periods are whole months ending on the last day of last month.
"Since 1958" means *all records available*, from 1958-01-01 to today.

| Measure | Definition |
| --- | --- |
| Active members | Roster records whose Status is Active (role accounts excluded) |
| Role accounts | `membership_type = Role` — officer positions, not members; excluded unless ticked |
| New members in a period | Roster records whose join date is in the period (bulk-load dates excluded, below) |
| Change / % change | This period minus the comparison period; % is shown as "n/a" when the comparison was 0 |
| Comparison periods | The immediately preceding period of equal length, and the same dates one year earlier |
| In records since 1958 | Roster records that have a join date. **Not** a complete club history |
| Tenure | Whole years from join date to today, in buckets |
| Renewal due | Expiration date within 30/60/90 days. "Active but past expiration" = Active with an expiration date already passed. Expiry more than 5 years out = no expiry |
| Members over time | Active people (or households) in each saved **full** import — nothing else |
| Retention / new / not in newer file / returned | Computed between consecutive full imports by person key |

### Historical limits — read this before quoting a trend

- **A current export cannot tell you past membership.** Counting today's members by join year only
  shows when *surviving* members joined; it misses everyone who left, so it is **not** "members
  in that year". The Reports tab therefore shows join-date reports as *new members who are
  still in the roster*, and totals over time **only** from saved dated imports.
- **Bulk-load join dates.** In the sample export 146 members share the join date 12/21/2022 —
  almost certainly when records were loaded into ClubExpress, not when people joined. Any date
  shared by many members (≥15 and ≥5% of dated members) is excluded from new-member counts and
  tenure and shown in its own "tenure unknown" bucket. Join dates before that load are mostly
  missing, so "since 1958" history is thin (one 1958 record in the sample).
- **Snapshots start now.** Each full import adds a point. Until a second full import exists there is
  no trend line, only a message saying so. Gaps between imports are shown as gaps.
- **Lapses, rejoins, households.** A member who disappears from a later full export is reported as
  "not in newer file" (could be a lapse, resignation or data issue; the site does not guess). A
  member who reappears is "returned". Households are counted by primary member number; a person
  who leaves a household appears under their own number.
- **Missing dates** are listed under *Missing or inconsistent data* and left out of date-based counts.
- Demographic reports (gender, age) are intentionally not provided: those columns are dropped at import.

## Privacy and security summary

- Login gate on every page; the roster is only ever sent to a logged-in session. Import and download
  endpoints check the session and (for writes) a CSRF token. CSV exports neutralize spreadsheet
  formulas (`=`, `+`, `-`, `@`). All member text is rendered with `textContent`.
- No raw CSV is stored on the server; no member data is in the repo, fixtures, logs, or the built bundle.
- Nothing is sent to third parties; the page loads no external scripts, fonts or images.




## The dashboard (kept deliberately simple)

Six cards — **Membership**, **New last month** (the last completed *meeting month*; its subtext gives 3 months and 1 year), **New this month so far** (the meeting month in progress, through today), **Renewed**, **Left to renew**, **Expired** — a one-line
last-import note, an "About these numbers" box, and up to four collapsed chart cards (new by month, households by type, new households by month,
total membership over time; fewer under Show: Members or Households). The dashboard always covers the whole club (roles excluded) and has no
filters; filter by status, type or place on **Reports** and **Members**. More breakdowns (status, type, tenure, geography, renewals, data quality)
are under Reports. Expand all / Collapse all appear only on pages with five or more sections.

## Collapsed sections

Pages open with their sections **collapsed** — except the **dashboard, which opens expanded** — covering each report and Monthly Meeting section, the Import history,
and the Developer panels. Click a section's heading or its ▸ / ▾ button to open it, or use **Expand all / Collapse all** at the top of the
page. What you open stays open while you work on that page (changing filters or the Show setting does not re-collapse it); switching pages or
reports collapses everything again. On the dashboard, clicking a chart card itself still opens its full page — only the ▸ button toggles it.
Count cards, the Members table and the full-page chart view are not collapsible. Printing always shows every section expanded.

## Table headers (sort / filter)

Every table with a header row uses the club's standard **TableKit** header (ported from CarShow / Silent Auction Manager):
a ▼ button on each column title opens *Sort A → Z*, *Sort Z → A*, *Clear Filter* and a checklist of that column's values
with *(Select All)*. Dates, numbers/money and text each sort correctly. A "Clear all column filters" button appears above
filtered tables. "Total" rows stay at the bottom and are re-summed for the rows left showing. This covers the Members
directory, every report's supporting table, the Monthly Meeting tables, the click-through member lists and the import
history. Code: `tkFillHeader` / `tkEnhance` in `App/src/app.js`. Exports (CSV) always contain the full table.

## Daily member sync (ClubExpress -> website, once a day)

A Windows scheduled task on the club's computer exports the ClubExpress **Additional Member Data** report every morning and imports it
as a **full snapshot**. Nothing ClubExpress-related is stored: the export drives a dedicated Chrome profile an officer signed into by hand
(shared with the CarShow and Vette Fest syncs), and the upload uses a **sync token** — not a password — created in the Developer menu.

**How it flows:** `App/sync/sync-members.js` → `clubexpress-members.js` (follows Control Panel → People → Additional Member Data, then posts that page's
own hidden "export" postback with the Active status ticked — exactly what its Export Answers popup does — and receives `answers.csv`; no browser clicking and
no ClubExpress JavaScript, so it runs headless) → the same parser/validator as the Developer → Import members screen (`src/csvimport.js`) → `POST members-sync.php`
(header `X-Sync-Token`). The server re-validates, then: an **identical** roster writes nothing ("No changes"); a changed roster becomes a dated snapshot (so *Total
membership over time* gets an exact point) and an Import-history row marked **Daily sync**; a file with **fewer than half** of the current members is refused as a truncated
export. After every run the site records ok/failed — the **dashboard shows a red notice** if the last run failed or none has succeeded in 36 hours; Developer → Daily sync
shows the details. Exports are kept in `Z:\Backup\ETCC\Membership\Additional Member Data Report\answers-YYYYMMDD.csv` for 60 days. Members who lapse (no longer
Active in ClubExpress) drop out of the next export and therefore out of the roster, exactly as with a manual full import.
**Another PC:** website → Admin → **Run on another PC** downloads `Setup-ETCC-PC.cmd` (built by `build.js` from `sync/setup-pc.ps1`), which does the steps below on its own, and `Remove-ETCC-PC.cmd` (`sync/remove-pc.ps1`), which removes the task.

**One-time setup by hand** (on the club computer, in `App\`):
1. `npm install` (installs `playwright-core`; it uses the installed Google Chrome).
2. `node sync\clubexpress-login.js` — sign into ClubExpress **in the window it opens (not your everyday Chrome), with “Remember Me” ticked**, and wait for CONFIRMED / DURABLE.
3. Website → Developer → **Daily sync → Create sync token**; copy it (shown once).
4. `powershell -ExecutionPolicy Bypass -File sync\set-token.ps1` and paste the token (hidden prompt; stored as the user variable `MEMBERSHIP_SYNC_TOKEN`).
5. `node sync\sync-members.js --dry-run` (no upload), then `node sync\sync-members.js` — the Import history shows a **Daily sync** row.
6. `powershell -ExecutionPolicy Bypass -File sync\install-scheduled-task.ps1` (task `membership-sync-members`, daily 6:30 AM; `-Time "07:15"` to change; `-Uninstall` removes it). Run it once now with `Start-ScheduledTask -TaskName membership-sync-members`.

**Maintenance:** if ClubExpress signs out (rare; weeks to months), the dashboard shows the failure — re-run step 2. If ClubExpress changes the report's
location, `node sync\clubexpress-members.js --discover --headed` walks the path and prints what is visible at each step. Replace or revoke the token any
time from Developer → Daily sync (the sync stops until a new token is installed). Local log: `App\sync\sync-members.local.log` (counts only, no member data).

## Insurance waiver job (scheduled download)

Admin -> Email -> **Insurance waiver job**: enable/disable, every 1-30 days at a time (Eastern), optional start/end dates, optional notice recipients,
**Save settings**, **Run now**, **Check status**, recent runs. It is picked up by the same 5-minute poll as the Dashboard and Membership emails:
`members-sync.php` answers `waivers: {trigger}` -> `sync/sync-members.js` -> `sync/waivers-job.js` -> `sync/waivers_download.py` (since 2026-12-05 run with `--trash`: copies each waiver email to `Insurance Waivers\Emails` and into the `Insurance Waivers` folder of etccwebsite.membership@gmail.com (needs `sync/gmail-membership-app-password.local`; nothing is trashed if that copy fails), then moves it to the Gmail Trash unless no PDF could be saved from it; saves new
PDFs, manifest keyed by SHA-256) -> `{status: "waivers", ok, saved, error}` back. State and history: `data/waiver-job.json` (server only). A failed scheduled
run is retried at most hourly. The notice email holds only the count; if it cannot be sent it is carried to the next run.

**Redacting:** `waivers_redact.py` blacks out ONLY the credit card fields (legal requirement: everything else on a waiver stays readable). It finds the card box with `waiver-card-template.png` (needs `opencv-python-headless`); a form where the box is not found gets no copy and is not uploaded. Matching and uploading: `waivers-auto.js`, or by hand with `waivers-upload.js` and its plan file.

The PC needs Python 3 on the PATH (or `MEMBERSHIP_PYTHON`) and the Gmail app password in `App\sync\gmail-app-password.local`. Output folder:
`MEMBERSHIP_WAIVERS_DIR`, default `Z:\Backup\ETCC\Insurance Waivers`. `Setup-ETCC-PC.cmd` copies the scripts and sets that variable on a new PC, but
does not install Python or the password. A new PC with an empty folder has no manifest, so its first run saves (and counts) every waiver again unless
`waivers-manifest.json` and the PDFs are copied over. OneDrive-link waivers also use Chrome through `playwright-core`.

## Setting up email for the reset links

Reset links are sent through the **same Hostinger mailbox settings the Car Show app uses**, as these variables in the *server's* `secrets.php` (the local `App\deploy\secrets.php`
already has them; upload that file by FTP — the deploy script never uploads it): `$SMTP_HOST`, `$SMTP_PORT` (465 = implicit TLS, 587 = STARTTLS), `$SMTP_USER`, `$SMTP_PASS`, `$SMTP_FROM`;
optionally `$RECOVERY_EMAIL` for a different recipient. PHP's raw `mail()` is not used (on this hosting it reports success but fails to deliver to Gmail). Never paste the mailbox
password into a chat or a web page. **Test:** website → Developer → **Recovery email → Send test email** — it shows whether SMTP is configured and the recipient (partly hidden); a success
message plus an email in the admin inbox (check spam the first time) means the Forgot password links will arrive. A failure message says why (wrong password, port, blocked login…).
## Show: Members / Households / Both (site-wide)

The dropdown at the right of the tab bar applies to **every page**. *Both* (default) shows `members/households`, e.g. 361/217;
*Members* or *Households* shows just that number. It drives all cards, the dashboard charts (the household-only charts appear in
*Households* and *Both*), and every report chart and table (a column per kind shown). The choice is remembered in the browser.
Households = single members + couple members ÷ 2.

## Renewal cards (Renewed / Left to renew / Expired) and renewal dates

Based on the expiration date (the export's `last_renewal_date` is filled for only a few members, so it is not used).
The club's **renewal start and end dates** (month and day, repeating every year) are set in the **Developer menu → Renewal dates**
(defaults Oct 1 and Dec 31) and stored on the server (`data/settings.json`), so every browser sees the same dates. Memberships expire on
the **end** date; the window may wrap a year-end (e.g. Nov 15 to Jan 31). The **renewal target** is the end date one year after the most
recent window's end — e.g. with Oct 1 – Dec 31 it is 12/31/2027 from Oct 1 2026 until Sep 30 2027.
- **Renewed** — expires on or after the target (already renewed for the next cycle).
- **Left to renew** — still current (expires today or later) but before the target; its card also shows when the window closes or next opens.
- **Expired** — expiration date is before today (this replaces the older "Active but past expiration" card).
Role/lifetime accounts (expiring 5+ years out) are left out. The Reports → Renewals & expirations table has the same three groups.

## Renewals tab

Tabs: Dashboard, **Renewals**, Monthly Meeting, Members. Shows the renewal start/end and the **new member auto renewal date** (a third month/day setting in
Developer menu -> Renewal dates, default Oct 1; people who join *after* it are renewed automatically for next year, so they are left out of that cycle's rate),
the **% of members (people) renewed**, a line chart of that % across the current window, and a bar chart per cycle 2024 and on.
- **Pool** for a cycle = non-role records paid through the window end (expiration on/after it), joined on/before the cutoff (no join date = included), lifetime dates excluded.
  **Renewed** = expires on/after the target (end date one year later). % = renewed / pool.
- **Line chart:** one point per saved full import this cycle (each snapshot now stores `renewalRows`, [expiration, joined] pairs) plus today's live value. Snapshots saved
  before this change have no rows, so the line fills in from the first import after deploy.
- **Bars:** cycle year Y (window opening in Y) measured on the first Feb 1 after the window ends. Uses the current roster's expiration dates, so it counts only people still on the file
  (survivor bias: it can run high) and a member who renewed late, after Feb 1, still counts as renewed.

## Total members / households over time (line charts)

The dashboard card **Total membership over time** (members and households as two lines under Show: Both, one line otherwise) opens a full
page with the eight periods (last month, 3/6 months, 1/2/5/10 years, since 1958), a supporting table and CSV/print. Two kinds of
points are drawn, and they are **not the same thing**:
- **Line — current members by recorded join date:** at each date, how many of *today's* active members had a join date on or
  before it. People who left are not in the export, so earlier points **understate** the club's real past totals, and a join date
  shared by many members (a data-load date such as 12/21/2022) appears as a **jump that is not real growth**. The last point is
  today's full roster and equals the Membership card. Households use single members + couple members ÷ 2.
- **Dots — saved imports (exact totals):** the true active members/households recorded at each full import. These are the only
  trustworthy past totals; one is added with each full import (a single dot until a second full import exists).

## Full-page charts (dashboard)

The dashboard cards **New members by month**, **Households by membership type** and **New households by month** are
clickable (⤢ full page). The full page has a **Period** picker — Last month, 3 months, 6 months, 1 year, 2 years,
5 years, 10 years, Since 1958 (rolling periods ending today, America/New_York) — plus CSV export, Print and a supporting
table that shows both members and households. Bars are weekly for a month, monthly up to 2 years, yearly for 5+ years and
since 1958 (leading empty years are skipped). Clicking a bar or table row lists the members behind it. *Households by
membership type* covers current active members who joined in the period; **Since 1958** is every current active member
(including those with bulk-load or missing join dates). Bulk-load join dates are left out of the new-member charts.

## Monthly Meeting tab

For the club's monthly meeting. A **meeting month** starts the **Wednesday after a month's first Tuesday** and ends
on the **next month's first Tuesday** (both days included; America/New_York) — e.g. Sep 2 – Oct 6, 2026, meeting Oct 6.
"Last month" is the latest period whose meeting day has arrived (on the meeting day itself that period is already
"last month"); the picker also offers "This month so far" (counts run through today) and the previous two years.
Tick which items to collect: **members who joined** (default: last month), summary counts (active members, households,
new members and households, change vs the previous month, expiring next month), **expirations** (next month, and those
that fell in the chosen month) and **anniversaries next month**. Export CSV and Print cover exactly what is ticked. Join
dates that are bulk-load dates are left out, as everywhere else.

## Developer menu and passwords

The hamburger menu has a **Developer** item protected by its own password (initial value supplied by the
owner; only its hash is in the code, and the menu warns until it is changed). Once unlocked (30 idle minutes)
you can **change the website login password**, **change the developer password** (no need to re-enter the current one while unlocked), and see a
**system check** (PHP version, data folder writable, roster/snapshot counts, password source, SMTP status).
Changing the website password signs out every other browser. **The developer password also works as the website login password**, but only after it has been changed from the initial one (the initial password is a known default and never unlocks member data); logging in with it does not unlock the Developer menu, which still asks for the password. Passwords are stored only as salted SHA-512 hashes
in `data/auth.json`, which overrides the hash in `secrets.php` once set. Five wrong developer passwords from one
address lock that menu for 15 minutes.

## Forgot password (same mechanism as the Car Show app)

- **Website login password:** the login page's **Forgot password?** link opens `forgot-password.php`. Pressing *Email a reset link* emails a one-time link (valid **24 hours**) to the
  club's admin address (`$RECOVERY_EMAIL`, default `etccwebsite.webmanager@gmail.com`) — never an address typed into the page. The link opens `reset-password.php`, where you
  **choose the new password** (at least 8 characters). Everyone else is signed out. The link works once.
- **Developer password:** the Developer unlock form's **Forgot the developer password?** opens `dev-forgot-password.php`, which (as in the Car Show app) is only reachable while logged in to
  the website, and works the same way through `dev-reset-password.php`. A changed developer password also opens the website.
- **Differences from the Car Show app (internal):** the new password's hash is stored in `data/auth.json` (as when changed in the Developer menu) rather than rewriting `secrets.php`; the
  token is stored only as a hash; and a reset email can be sent at most once every 5 minutes per password so the public page cannot flood the admin inbox.
- **If email isn't working:** delete the password entries by FTP — removing `data/auth.json` makes the website password fall back to `$PASSWORD_HASH` in `secrets.php` and the developer password
  fall back to the initial one (change both again straight away) — or fix the mailbox settings below and use Developer → Recovery email → *Send test email*.
## Backup and restore

- `/ETCCMMBackup` downloads `members-data.json`, `member-import-history.json` and the `data/`
  folder (snapshots, rejected-row files) over FTPS, plus a zip of the repo, to
  `Z:\Backup\websites\MM\Backup`.
- **Restore:** upload the files back to the app folder over FTPS (same names and folders). Snapshots are
  independent files, so restoring only the roster keeps history intact.

## Tests

`cd App && npm test` — CSV parsing, dates, mapping, validation, duplicates, repeated imports,
full/partial semantics, export safety, period boundaries, every metric, chart-vs-table totals,
snapshot movement. Fixtures are synthetic.
The PHP files (`lib.php`, `members-import.php`, `index.php`) are **not** covered by `npm test`; they were
checked by review only until PHP is installed and exercised on the server.

## Version number

The footer shows `vYYYY.MM.DD.HH.MM`: the build date and 24-hour time (America/New_York), remembered in `App/version.json`.
`MEMBERSHIP_VERSION=2026.10.19.14.05 node build.js` forces a version for one build;
`MEMBERSHIP_NO_BUMP=1` builds without recording one (previews).

**Export statuses (changed 2026-10-24).** The daily export now asks ClubExpress for status ids 1,2,3 = Active, Expired, Dropped (`MEMBERSHIP_STATUS_IDS` overrides).
Lapsed people are in the roster so the Renewals bar chart can count them; the Dashboard, Monthly Meeting and snapshots still count Active only, and the Members tab opens
filtered to Active. ClubExpress only lists lapsed members for roughly the last year, so the bar chart skips years with none on file (2024 and 2025 today).

## Job run history

Every scheduled job (data import, Dashboard and Membership emails, insurance waiver job, Reeder email) keeps a run history in Admin with a "How to correct" column for failures (`logic.js` `jobFix`). A claimed run that never reports back is recorded as failed. The waiver history also shows Waiver emails found and member profiles added since the last run (counts only; adding to profiles stays a manual step with `waivers-upload.js`). A computer that is off produces no row until it checks in again.

**Job result emails** (a "Job result email" section in each job's own Admin card, `data/job-notify.json`): Off / Failures only / Every run, with its own recipient list (blank = admin mailbox). Results are queued and sent at the end of the request (`membership_job_result_queue`). The fix wording is shared by screen and email in `deploy/job-fixes.json` (uploaded by `ftp-deploy.sh`).

**Chrome does not interrupt:** the one job that needs a real Chrome window (the not-logged-in report) runs on a separate hidden Windows desktop via `sync/run-hidden-desktop.ps1`, so it never takes focus (`node sync/clubexpress-notloggedin.js --show` to watch it). Other scheduled jobs use headless Chrome.

Since 2026-12-05 every email found is processed independently (one failure does not stop the rest), the website's own waiver job emails are ignored, and the waiver history shows each email's time, From, Subject and an "Open email" Gmail link to the copy in the membership mailbox (stored on the server, shown only in Admin; result emails still carry counts only).

Every job history row has a **Delete** button (`job_history_delete` -> `membership_job_history_delete`); it removes only the row.

The waiver history's **Members with waivers** column lists, per found email, the members its forms were added to and verified (from `waivers-manifest.json`); a form not yet added shows as "waiting: <file>".

Since 2026-12-05 the Dashboard email, Membership email and Insurance waiver job cards are in an Admin section called **Jobs**; **Email** holds the Email log and Recovery email.

**Current waiver workflow (2026-12-05, replaces the webmaster-mailbox and Trash steps above):** only that mailbox is read, and only the folders listed in Admin -> Insurance waivers -> Folders to scan (default **Inbox** and **Junk Mail**, i.e. Gmail's Spam, found by its `\Junk` marker; added 2026-12-06 because a waiver share link landed in Junk) is searched; since 2026-12-06 an email counts as a waiver email when "waiver(s)" is in its subject, or in its text if it also has a PDF or a OneDrive link, and OneDrive links are opened only for club senders or the addresses/domains under "Also open OneDrive links in email from" (`--trust`) (`gmail-membership-app-password.local`). Per "Waiver(s)" email: save PDFs, copy the email to `Insurance Waivers\Emails`, move it into that mailbox's `Insurance Waivers` folder. Nothing is deleted; an email whose OneDrive link failed stays in the Inbox. The webmaster mailbox and `gmail-app-password.local` are no longer used.

The Admin card is now **Insurance waivers**, with **Email to read from** (default etccwebsite.membership@gmail.com) and **Folder to file in** (default Insurance Waivers), sent to the PC with each claim (`--account`, `--folder`). Password file per mailbox: membership `gmail-membership-app-password.local`, webmaster `gmail-app-password.local`, any other `gmail-<name before @>-app-password.local` (all git-ignored).

Waiver history **View email** shows the email inside Admin (date, From, Subject, attachment names, up to 4000 characters of text with 13-19 digit runs hidden; attachment contents stay on the PC). The Gmail link beside it works only in a browser signed in to that mailbox.

The Gmail link was removed (it opened whichever account the browser defaulted to). Rows recorded without the email text can be filled from the saved copies: `node sync/waivers-backfill.js` on the club computer.

Insurance waivers can run **every N days at a time** or **every N hours** (1-23, `everyHours` in `data/waiver-job.json`, `membership_waiver_next_due`): N hours after the last run of any kind.

The Insurance waivers result email also lists the members who had a waiver among the emails found, and forms not yet added to a member (`membership_waiver_names_text`).

Insurance waivers card: **Only send emails when an insurance waiver email is found to process** (`onlyWhenFound`): a successful run that found no waiver email sends no result email; a failed run still does. The "new waivers" notice already only goes out when new PDFs were saved.

## Per-site permissions (2026-12-06)

Four built-in permissions, one per club website: **Membership Manager** (`website_login`, the old "Website Login"), **Car Show** (`carshow`), **Silent Auction Manager (SAM)** (`sam`), **Vette Fest** (`vettefest`). A personal link made under a permission works ONLY for that website: `membership_access_check($token, $site)` here, `sso-verify.php` (`{token, site}`) for the others. Links open at `membership_permission_site_url()` (the site's own address). The other sites give a **read-only** session and keep their own remembered-browser cookie; revoking the permission/link here ends access on every site at its next visit. Custom permissions added in Admin sign in nowhere.

**All Websites** (`all_sites`, added 2026-12-06): one link that signs in to each of the four sites (Membership Manager, and read-only on Car Show, SAM, Vette Fest). `membership_access_check($token, $site)` accepts an `all_sites` link for any of the four (`MEMBERSHIP_ALL_SITE_KEYS`); emails and Create link list all four addresses (`membership_link_text`, `membership_permission_site_urls`). Revoking the member's All Websites approval ends it everywhere.

**Waiver result email links (2026-12-06):** waiver PDFs are NOT uploaded to the website (owner's decision: they hold personal details); they stay in the insurance waiver folder on the club PC. The result email links each found email (and each not-yet-matched form's name) to `waiver-view.php?e=` (Admin unlocked required; shows sender, subject, text and the PDF names), and members who had a waiver to their ClubExpress profile (page 511, needs the member id the upload step now saves in the manifest, so only waivers verified from now on get a profile link). `lib-extra.php` holds these helpers and the access history (lib.php is kept under ~145 KB: the host's FTP failed uploading it at ~147 KB).
