// The scheduled "ETCC insurance waiver" job on the club PC: runs waivers_download.py (with --file: reads the folders chosen in Admin (Inbox and Junk Mail unless changed) of the membership mailbox, saves new PDFs, copies each waiver email to the Emails folder and then
// moves it into that mailbox's Insurance Waivers folder;
// and records them in the manifest) and boils its output down to counts. Redacting and uploading to ClubExpress are NOT
// part of this job: a person has to match each form to its signer(s) first (see waivers-upload.js).
// Only counts and the script's own fixed messages leave this file: file names and email subjects name members.
const fs = require("fs");
const path = require("path");
const cp = require("child_process");

const DEFAULT_OUT = "Z:\\Backup\\ETCC\\Insurance Waivers";
const TIMEOUT = 15 * 60000;
// The messages waivers_download.py ends with that are safe to show on the website.
const KNOWN = [/^Could not open the mailbox/, /^Gmail search failed/, /^\d+ OneDrive link\(s\) could not be downloaded/, /^\d+ email\(s\) could not be moved to the filing folder/, /(membership|chosen) mailbox/, /folder to scan was not found/, /^\d+ email\(s\) could not be processed/];

// Counts from the download's manifest: forms on file, member profiles a waiver was added to (and verified) by the manual
// upload step, and forms still waiting to be added. null when the manifest cannot be read.
function manifestCounts(manifest) {
  if (!manifest || typeof manifest.files !== "object" || !manifest.files) return null;
  const entries = Object.values(manifest.files);
  const verified = (e) => (Array.isArray(e.upload) ? e.upload.filter((u) => u && u.verified) : []);
  return { forms: entries.length, profiles: entries.reduce((n, e) => n + verified(e).length, 0), waiting: entries.filter((e) => !verified(e).length).length };
}

// How many Waiver emails the run found in the Inbox, or null if it never got that far.
function emailsFound(stdout) {
  const m = /^(\d+) email\(s\) in the (?:Inbox|scanned folders)/m.exec(String(stdout || ""));
  return m ? Number(m[1]) : null;
}

// The waiver emails the run found (date, sender, subject, message id -- shown only in Admin), their dates, and how many it filed or left in the Inbox.
function emailOutcome(stdout) {
  const text = String(stdout || "");
  const num = (re) => { const m = re.exec(text); return m ? Number(m[1]) : null; };
  const emailDates = (text.match(/^found: .*$/gm) || []).map((l) => l.slice(7).trim()).filter((d) => /^\d{4}-\d\d-\d\dT/.test(d)).slice(0, 50);
  const emailList = [];
  for (const line of text.match(/^email: .*$/gm) || []) {
    try { const e = JSON.parse(line.slice(7)); if (emailList.length < 50) emailList.push({ date: String(e.date || ""), from: String(e.from || ""), subject: String(e.subject || ""), messageId: String(e.messageId || ""), members: Array.isArray(e.members) ? e.members.map(String).slice(0, 20) : [], body: String(e.body || "").slice(0, 4000), attachments: Array.isArray(e.attachments) ? e.attachments.map(String).slice(0, 20) : [], files: Array.isArray(e.files) ? e.files.map(String).slice(0, 20) : [], profiles: e.profiles && typeof e.profiles === "object" ? Object.fromEntries(Object.entries(e.profiles).slice(0, 20).map(([k, v]) => [String(k), String(v)])) : {} }); }
    catch (err) { /* a cut-off line */ }
  }
  return { emailDates, emailList, filed: num(/^(\d+) email\(s\) filed in the folder\./m), noPdf: num(/^(\d+) filed email\(s\) had no waiver PDF\./m), kept: num(/^(\d+) email\(s\) left (?:in the Inbox|where they were found)\./m) };
}

// result of spawnSync -> { ok, saved, message }
function parseWaiverRun(run) {
  const lines = (s) => String(s || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = lines(run.stdout), err = lines(run.stderr);
  const total = out.map((l) => /^(\d+) new PDF\(s\)\./.exec(l)).filter(Boolean)[0];
  // A run that stopped part way printed no total: count what it had already saved.
  const saved = total ? Number(total[1]) : out.filter((l) => l.startsWith("saved: ")).length;
  if (!run.error && run.status === 0 && total) return { ok: true, saved, message: "" };
  let message;
  if (run.error && run.error.code === "ENOENT") message = "Python was not found on the club computer.";
  else if (run.error && run.error.code === "ETIMEDOUT") message = "The download took too long and was stopped.";
  else if (run.error) message = "The download could not be run (" + (run.error.code || "unknown error") + ").";
  else {
    const known = err.find((l) => KNOWN.some((re) => re.test(l)));
    const type = /^([A-Za-z_.]*(?:Error|Exception|abort))\b/.exec(err[err.length - 1] || "");
    if (known) message = known;
    else message = "The download script failed" + (type ? " (" + type[1] + ")" : " (exit " + run.status + ")") + ". Run waivers_download.py on the club computer to see why.";
  }
  return { ok: false, saved, message };
}

function runWaiverDownload(opts = {}) {
  const env = opts.env || process.env;
  const out = env.MEMBERSHIP_WAIVERS_DIR || DEFAULT_OUT;
  const run = cp.spawnSync(env.MEMBERSHIP_PYTHON || "python", [path.join(__dirname, "waivers_download.py"), "--out", out, "--file"].concat(opts.account ? ["--account", String(opts.account)] : [], opts.folder ? ["--folder", String(opts.folder)] : [], [].concat(...(Array.isArray(opts.scan) ? opts.scan : []).map((n) => ["--scan", String(n)])), [].concat(...(Array.isArray(opts.trust) ? opts.trust : []).map((n) => ["--trust", String(n)]))),
    { encoding: "utf8", timeout: TIMEOUT, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: Object.assign({}, env, { PYTHONIOENCODING: "utf-8" }) });
  let auto = { tried: 0, ok: true, note: "" };
  if (run.status === 0 && Array.isArray(opts.roster) && opts.roster.length) { try { auto = require("./waivers-auto").runAuto(out, opts.roster, env); } catch (e) { auto = { tried: 0, ok: false, note: "Adding forms to member profiles failed." }; } }
  let counts = null;
  try { counts = manifestCounts(JSON.parse(fs.readFileSync(path.join(out, "waivers-manifest.json"), "utf8"))); } catch (e) { /* no manifest yet */ }
  const outcome = emailOutcome(run.stdout);
  if (auto.tried) { try { require("./waivers-auto").refreshEmailList(outcome.emailList, JSON.parse(fs.readFileSync(path.join(out, "waivers-manifest.json"), "utf8"))); } catch (e) { /* keep the list as the download printed it */ } }
  return Object.assign(parseWaiverRun(run), { dir: out, auto, stdout: run.stdout, emails: emailsFound(run.stdout) }, outcome, counts || {});
}

module.exports = { parseWaiverRun, runWaiverDownload, manifestCounts, emailsFound, emailOutcome };
