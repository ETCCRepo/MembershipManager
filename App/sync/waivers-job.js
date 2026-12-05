// The scheduled "ETCC insurance waiver" job on the club PC: runs waivers_download.py (read-only on Gmail; saves new PDFs
// and records them in the manifest) and boils its output down to counts. Redacting and uploading to ClubExpress are NOT
// part of this job: a person has to match each form to its signer(s) first (see waivers-upload.js).
// Only counts and the script's own fixed messages leave this file: file names and email subjects name members.
const path = require("path");
const cp = require("child_process");

const DEFAULT_OUT = "Z:\\Backup\\ETCC\\Insurance Waivers";
const TIMEOUT = 15 * 60000;
// The messages waivers_download.py ends with that are safe to show on the website.
const KNOWN = [/^Missing .*gmail-app-password\.local/, /^Gmail refused the sign-in/, /^Could not open the mailbox/, /^Gmail search failed/, /^Could not read message \d+/, /^\d+ OneDrive link\(s\) could not be downloaded/];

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
    if (known) message = /^Missing /.test(known) ? "The Gmail app password file (gmail-app-password.local) is missing on the club computer." : known;
    else message = "The download script failed" + (type ? " (" + type[1] + ")" : " (exit " + run.status + ")") + ". Run waivers_download.py on the club computer to see why.";
  }
  return { ok: false, saved, message };
}

function runWaiverDownload(opts = {}) {
  const env = opts.env || process.env;
  const run = cp.spawnSync(env.MEMBERSHIP_PYTHON || "python", [path.join(__dirname, "waivers_download.py"), "--out", env.MEMBERSHIP_WAIVERS_DIR || DEFAULT_OUT],
    { encoding: "utf8", timeout: TIMEOUT, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: Object.assign({}, env, { PYTHONIOENCODING: "utf-8" }) });
  return parseWaiverRun(run);
}

module.exports = { parseWaiverRun, runWaiverDownload };
