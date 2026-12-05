// Sends the text of the saved waiver emails (the .eml copies in the "Emails" folder) to the website, which fills it into
// history rows that were recorded without it, so their "View email" button appears. Safe to run again: rows that already
// have the text are left alone. Needs MEMBERSHIP_SYNC_TOKEN, like the sync.
//
//   node sync/waivers-backfill.js
const path = require("path");
const cp = require("child_process");
const https = require("https");
const { emailOutcome } = require("./waivers-job");

const SITE = (process.env.MEMBERSHIP_SITE_URL || "https://etccapps.com/apps/membershipmanager").replace(/\/+$/, "");
const TOKEN = (process.env.MEMBERSHIP_SYNC_TOKEN || "").trim();
const OUT = process.env.MEMBERSHIP_WAIVERS_DIR || "Z:\\Backup\\ETCC\\Insurance Waivers";

function post(payload) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const u = new URL(SITE + "/members-sync.php");
    const req = https.request({ method: "POST", hostname: u.hostname, path: u.pathname, timeout: 60000,
      headers: { "Content-Type": "application/json", "Content-Length": body.length, "X-Sync-Token": TOKEN } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => { let j = null; try { j = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json: j }); });
    });
    req.on("timeout", () => req.destroy(new Error("The website did not answer in time.")));
    req.on("error", reject);
    req.end(body);
  });
}

(async () => {
  if (!TOKEN) throw new Error("MEMBERSHIP_SYNC_TOKEN is not set on this computer.");
  const run = cp.spawnSync(process.env.MEMBERSHIP_PYTHON || "python", [path.join(__dirname, "waivers_download.py"), "--out", OUT, "--describe-saved"],
    { encoding: "utf8", timeout: 5 * 60000, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: Object.assign({}, process.env, { PYTHONIOENCODING: "utf-8" }) });
  if (run.status !== 0) throw new Error("The saved emails could not be read (exit " + run.status + ").");
  const list = emailOutcome(run.stdout).emailList;
  console.log("Saved waiver emails read: " + list.length);
  if (!list.length) return;
  const res = await post({ status: "waiverEmails", emailList: list });
  if (res.status !== 200 || !res.json || !res.json.ok) throw new Error("The website did not accept them (HTTP " + res.status + ").");
  console.log("History entries filled in: " + res.json.filled);
})().catch((e) => { console.error("FAILED: " + e.message); process.exit(1); });
