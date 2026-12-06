// Daily member sync: exports the ClubExpress "Additional Member Data" report, parses and checks it with the
// same code the website's Import tab uses (src/csvimport.js), and sends the roster to the site.
//
//   node sync/sync-members.js [--file path.csv] [--dry-run] [--headed]
//
//   --file     use this CSV instead of exporting from ClubExpress (testing, or a manual export)
//   --dry-run  parse and report what WOULD be sent; contacts nobody and needs no token
//   --headed   show the Chrome window during the ClubExpress export
//   --nli-file use this CSV for the "Members who have not logged in" report instead of exporting it
//   --no-nli   skip the "Members who have not logged in" report
//
// After the roster, the same run exports ClubExpress's "Members who have not logged in" report (sync/clubexpress-
// notloggedin.js; that one needs a VISIBLE Chrome window) and sends it to the site's "Not Logged In" tab. A failure
// there is logged and reported to the site but never undoes or fails the roster sync.
//
// Environment:
//   MEMBERSHIP_SYNC_TOKEN   (required to upload) created in the website's Developer menu -> Daily sync and
//                           stored by sync/set-token.ps1 as a Windows user environment variable
//   MEMBERSHIP_SITE_URL     (optional) defaults to https://etccapps.com/apps/membershipmanager
//   MEMBERSHIP_EXPORTS_DIR  (optional) where exported CSVs are kept
//
// ClubExpress credentials are never stored or used here: the export drives a dedicated Chrome profile that an
// officer signed into by hand (sync/clubexpress-login.js). When that session lapses the run fails with a clear
// message AND reports the failure to the site, which shows it on the dashboard.
//
// Exit code 0 = synced (or nothing to change); 1 = failed. Nothing member-related is ever written to the log.
const fs = require("fs");
const path = require("path");
const https = require("https");
const http = require("http");
const I = require("../src/csvimport.js");

const SITE = (process.env.MEMBERSHIP_SITE_URL || "https://etccapps.com/apps/membershipmanager").replace(/\/+$/, "");
const EXPORTS_DIR = process.env.MEMBERSHIP_EXPORTS_DIR || "Z:/Backup/ETCC/Membership/Additional Member Data Report";
const TOKEN = (process.env.MEMBERSHIP_SYNC_TOKEN || "").trim();
const LOCAL_LOG = path.join(__dirname, "sync-members.local.log");
const NLI_DIR = process.env.MEMBERSHIP_NLI_DIR || "Z:/Backup/ETCC/Membership/Members Not Logged In";
const MIN_MEMBERS = 20; // a real club export is far larger; fewer means a wrong or empty report

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => { const i = args.indexOf(name); return i !== -1 ? args[i + 1] : null; };

function stamp() { return new Date().toLocaleString("en-US", { timeZone: "America/New_York", hour12: false }); }
const RUN_LOG = [];
function log(msg) {
  const line = "[" + stamp() + "] " + msg;
  RUN_LOG.push(line);
  console.log(line);
  try {
    fs.appendFileSync(LOCAL_LOG, line + "\n");
    if (fs.statSync(LOCAL_LOG).size > 400000) { // keep the log small: drop the oldest half
      const lines = fs.readFileSync(LOCAL_LOG, "utf8").split("\n");
      fs.writeFileSync(LOCAL_LOG, lines.slice(Math.floor(lines.length / 2)).join("\n"));
    }
  } catch (e) { /* logging must never break the sync */ }
}

// Reads and checks one CSV. Returns what would be sent. Throws a plain-English Error when it is unusable.
function prepare(csvPath) {
  const bytes = fs.readFileSync(csvPath);
  const dec = I.decodeBytes(new Uint8Array(bytes));
  const rows = I.parseCsv(dec.text);
  if (rows.length < 2) throw new Error("The exported file is empty.");
  const sug = I.suggestMapping(rows[0]);
  if (sug.missingRequired.length) throw new Error("The export is missing required columns (" + sug.missingRequired.join(", ") + ") -- ClubExpress may have changed the report.");
  if (sug.mapping.memberNumber === null) throw new Error("The export has no member_number column, so members cannot be matched -- ClubExpress may have changed the report.");
  const built = I.buildMembers(rows, sug.mapping);
  if (built.fatal) throw new Error(built.warnings[0] || "The export could not be read.");
  if (built.members.length < MIN_MEMBERS) throw new Error("The export has only " + built.members.length + " members; that is not the full roster, so nothing was sent.");
  const households = new Set(built.members.filter((m) => !m.isRole).map((m) => m.household)).size;
  return { members: built.members, rejected: built.rejected, sourceFile: path.basename(csvPath), dataRows: rows.length - 1, encoding: dec.encoding, households };
}

function request(method, urlStr, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === "http:" ? http : https;
    const req = lib.request({ method, hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, headers: Object.assign({ Connection: "close" }, headers), agent: false, timeout: 180000 }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on("timeout", () => req.destroy(new Error("The website did not answer in time.")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function post(payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  // One retry on a dropped connection (the waiver download blocks this process for a minute, so a reused socket goes stale).
  const send = () => request("POST", SITE + "/members-sync.php", { "Content-Type": "application/json", "Content-Length": body.length, "X-Sync-Token": TOKEN }, body);
  try { return await send(); } catch (e) { if (!/ECONN|EPIPE|socket|ETIMEDOUT/i.test(e.code + " " + e.message)) throw e; return send(); }
}

// Best-effort: tell the site this run failed so the dashboard can say so. Never throws.
async function reportFailure(message) {
  if (!TOKEN || flag("--dry-run")) return;
  try { await post({ status: "failed", error: String(message).slice(0, 250) }); } catch (e) { log("(could not report the failure to the site: " + e.message + ")"); }
}

// Exported files made by this script are named answers-YYYYMMDD.csv; keep two months of them.
function pruneOldExports() {
  try {
    const cutoff = Date.now() - 60 * 86400000;
    for (const f of fs.readdirSync(EXPORTS_DIR)) {
      if (!/^answers-\d{8}\.csv$/.test(f)) continue;
      const full = path.join(EXPORTS_DIR, f);
      if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full);
    }
  } catch (e) { /* not important */ }
}

// --if-due: the frequent poll task. Cheap check first; the export only runs when the site says a sync is due (daily time passed, or "Sync now" pressed).
// The poll answer says whether a sync is due ({requested}) and/or a Dashboard email is due ({dashboard: {trigger, renderToken}}).
async function pollSite() {
  if (!TOKEN) return null;
  try {
    const res = await post({ status: "poll" });
    return res.status === 200 && res.json ? res.json : null;
  } catch (e) { return null; } // offline or site down: try again at the next poll
}

// The periodic Dashboard email: screenshot the live Dashboard through the one-time render link, post the picture to the
// site, which emails it. Never throws; a failure is logged and reported to the site (Admin -> Dashboard email).
async function dashboardEmail(claim, kind) {
  const name = kind === "membership" ? "Membership email" : "Dashboard email";
  try {
    log(name + " (" + claim.trigger + "): taking the screenshot.");
    const { captureDashboard, WIDTH } = require("./dashboard-screenshot");
    let figures = {};
    const png = await captureDashboard({ siteUrl: SITE, renderToken: claim.renderToken, view: kind, log, onFigures: (f) => { figures = f; } });
    const res = await post({ status: "dashboard", kind, image: png.toString("base64"), cssWidth: WIDTH, percent: figures.percent || "" });
    if (res.status !== 200 || !res.json || !res.json.ok) throw new Error("the website did not send it: " + ((res.json && (res.json.message || res.json.error)) || ("HTTP " + res.status)));
    log(name + ": " + res.json.message);
  } catch (err) {
    log(name + " FAILED: " + err.message);
    try { await post({ status: "dashboardFailed", kind, error: String(err.message).slice(0, 250) }); } catch (e) { /* best effort */ }
  }
}

// The scheduled insurance waiver download (Admin -> Insurance waiver job). Never throws; the result (counts only) goes to
// the site, which records it and emails the "waivers are waiting" notice.
async function waiverJob(claim) {
  try {
    RUN_LOG.length = 0;
    log("Insurance waiver download (" + claim.trigger + ") starting.");
    const { runWaiverDownload } = require("./waivers-job");
    const r = runWaiverDownload({ account: claim.readFrom, folder: claim.folder, scan: claim.scanFolders, trust: claim.trustedSenders, roster: claim.roster });
    for (const l of String(r.stdout || "").split("\n")) if (/^(problem with|ignored:|OneDrive)/.test(l.trim())) log("  " + l.trim());
    if (r.auto && r.auto.tried) log("  Forms matched by file name and sent to member profiles: " + r.auto.tried + (r.auto.ok ? "" : " (" + r.auto.note + ")"));
    log("Insurance waiver download: " + r.saved + " new PDF(s)." + (r.ok ? "" : " FAILED: " + r.message));
    const res = await post({ status: "waivers", ok: r.ok, saved: r.saved, error: r.message, emails: r.emails, forms: r.forms, profiles: r.profiles, waiting: r.waiting, emailDates: r.emailDates, emailList: r.emailList, filed: r.filed, noPdf: r.noPdf, kept: r.kept, log: RUN_LOG.slice(-40).join(String.fromCharCode(10)) });
    if (res.status !== 200 || !res.json || !res.json.ok) throw new Error("the website did not record it: " + ((res.json && (res.json.message || res.json.error)) || ("HTTP " + res.status)));
    log("Insurance waiver job: " + res.json.message);
  } catch (err) {
    log("Insurance waiver job FAILED: " + err.message);
  }
}

// Two runs (daily + a requested one) must not fight over the Chrome profile.
const LOCK = path.join(__dirname, "sync-members.lock");
function takeLock() {
  try { if (Date.now() - fs.statSync(LOCK).mtimeMs < 30 * 60000) return false; } catch (e) { /* no lock */ }
  try { fs.writeFileSync(LOCK, String(process.pid)); } catch (e) { /* ignore */ }
  return true;
}
function dropLock() { try { fs.unlinkSync(LOCK); } catch (e) { /* ignore */ } }

// Reads the not-logged-in CSV into plain rows keyed by the report's own column names (Name, Location, Email, Phone,
// Join Date, Exp Date, Last Renewal). Throws when the file is not that report.
function prepareNotLoggedIn(csvPath) {
  const dec = I.decodeBytes(new Uint8Array(fs.readFileSync(csvPath)));
  const rows = I.parseCsv(dec.text);
  if (!rows.length) throw new Error("The not-logged-in report is empty.");
  const head = rows[0].map((h) => String(h).trim().toLowerCase());
  const col = (name) => head.indexOf(name);
  const need = ["name", "email"];
  for (const n of need) if (col(n) === -1) throw new Error("The not-logged-in report has no \"" + n + "\" column -- ClubExpress may have changed it.");
  const pick = (r, name) => { const i = col(name); return i === -1 ? "" : String(r[i] == null ? "" : r[i]).trim(); };
  // ClubExpress ends the CSV with footer lines (a record count, a page line) that have only one or two cells: skip them.
  const out = rows.slice(1).filter((r) => r.length >= 3 && r.some((c) => String(c).trim() !== "")).map((r) => ({
    name: pick(r, "name"), location: pick(r, "location"), email: pick(r, "email"), phone: pick(r, "phone"),
    joinDate: pick(r, "join date"), expDate: pick(r, "exp date"), lastRenewal: pick(r, "last renewal"),
  }));
  return { rows: out, sourceFile: path.basename(csvPath) };
}

async function syncNotLoggedIn() {
  try {
    let csvPath = option("--nli-file");
    if (!csvPath) {
      const { exportNotLoggedInCsv } = require("./clubexpress-notloggedin");
      csvPath = await exportNotLoggedInCsv({ destDir: NLI_DIR, log });
    }
    const prep = prepareNotLoggedIn(csvPath);
    log("Not-logged-in report: " + prep.rows.length + " members.");
    if (flag("--dry-run")) return;
    const res = await post({ mode: "notLoggedIn", sourceFile: prep.sourceFile, rows: prep.rows });
    if (res.status !== 200 || !res.json || !res.json.ok) throw new Error("the website refused it: " + ((res.json && res.json.error) || ("HTTP " + res.status)));
    log("Not-logged-in list updated on the site.");
  } catch (err) {
    log("Not-logged-in report FAILED: " + err.message);
    if (TOKEN && !flag("--dry-run")) { try { await post({ status: "nliFailed", error: String(err.message).slice(0, 250) }); } catch (e) { /* best effort */ } }
  }
}

async function main() {
  log("Daily member sync starting" + (flag("--dry-run") ? " (dry run)" : ""));
  if (!flag("--dry-run") && !TOKEN) throw new Error("MEMBERSHIP_SYNC_TOKEN is not set on this computer -- run sync/set-token.ps1 (the token comes from the website's Developer menu -> Daily sync).");

  let csvPath = option("--file");
  if (!csvPath) {
    const { exportMembersCsv } = require("./clubexpress-members");
    if (!fs.existsSync(EXPORTS_DIR)) throw new Error("The exports folder does not exist: " + EXPORTS_DIR);
    csvPath = await exportMembersCsv({ destDir: EXPORTS_DIR, log, headless: !flag("--headed") });
    pruneOldExports();
  } else {
    log("Using " + path.basename(csvPath));
  }

  const prep = prepare(csvPath);
  log("Read " + prep.dataRows + " rows (" + prep.encoding + "): " + prep.members.length + " people, " + prep.households + " households, " + prep.rejected.length + " rejected rows.");

  // A dry run of a given file stays offline: the not-logged-in report is only read if its file is given too.
  if (flag("--dry-run")) { if (!flag("--no-nli") && (!option("--file") || option("--nli-file"))) await syncNotLoggedIn(); log("Dry run: nothing was sent."); return; }

  const res = await post({ mode: "full", sourceFile: prep.sourceFile, members: prep.members, rejected: prep.rejected });
  if (res.status !== 200 || !res.json || !res.json.ok) {
    const why = (res.json && res.json.error) || ("HTTP " + res.status + " " + res.text.slice(0, 120).replace(/\s+/g, " "));
    throw new Error("The website refused the import: " + why);
  }
  const r = res.json;
  log(r.changed ? "Site updated: " + r.added + " added, " + r.updated + " updated, " + r.notInFile + " no longer in the export." : "No changes since the last sync.");
  if (!flag("--no-nli")) await syncNotLoggedIn();
}

(async () => {
  // The lock is taken BEFORE asking the site what is due: asking claims the job, so a run that then found the lock busy
  // would drop it. A dry run of a given file touches neither ClubExpress nor the site, so it takes no lock.
  const locked = !(flag("--dry-run") && option("--file"));
  if (locked && !takeLock()) { if (!flag("--if-due")) log("Another sync is already running; skipping."); process.exit(0); }
  let poll = null;
  let syncError = null;
  try {
    if (flag("--if-due")) {
      poll = await pollSite();
      if (!poll || (!poll.requested && !poll.dashboard && !poll.membership && !poll.waivers)) return;
    }
    // A sync first (so the Dashboard picture shows fresh data), then the Dashboard email; a failed sync never blocks the email.
    if (!poll || poll.requested) { try { await main(); } catch (e) { syncError = e; } }
    if (poll && poll.dashboard) await dashboardEmail(poll.dashboard, "dashboard");
    if (poll && poll.membership) await dashboardEmail(poll.membership, "membership");
    if (poll && poll.waivers) await waiverJob(poll.waivers);
  } finally { if (locked) dropLock(); }
  if (syncError) throw syncError;
})().then(() => process.exit(0)).catch(async (err) => {
  log("FAILED: " + err.message);
  await reportFailure(err.message);
  process.exit(1);
});
