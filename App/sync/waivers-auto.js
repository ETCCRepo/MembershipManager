// Automatic matching of saved waiver forms to member profiles, by FILE NAME only (the forms are handwritten scans).
// A saved form is named "<date> <Last name> <initials> Waiver ....pdf" (for example "2026-12-06 Gross D Waiver 2027.pdf").
// It is matched only when exactly ONE active, non-role member has that last name and a first name starting with the first
// initial; the form is then added to every active member of that member's household (a couple signs one form). Anything else
// (no member, two members, an odd file name) stays "waiting" for a person. Nothing here touches ClubExpress: runAuto() hands
// the plan to the existing redact and upload scripts, which verify every upload.
const fs = require("fs");
const path = require("path");
const cp = require("child_process");

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// -> { last, initial } or null
function parseFormName(file) {
  const m = /^\d{4}-\d{2}-\d{2}\s+(.+?)\s+([A-Za-z]{1,3})\s+Waiver\b/i.exec(String(file || ""));
  if (!m) return null;
  return { last: m[1].trim(), initial: m[2][0].toLowerCase() };
}

// roster: [{ number, name, first, last, household }] (active, non-role members only)
// -> { members: [{ number, name }] } or { skip: "reason" }
function matchForm(file, roster) {
  const p = parseFormName(file);
  if (!p) return { skip: "the file name is not in the 'date Last Initial Waiver' form" };
  const hits = roster.filter((r) => norm(r.last) === norm(p.last) && norm(r.first)[0] === p.initial);
  if (hits.length !== 1) return { skip: hits.length ? hits.length + " members fit the file name" : "no member fits the file name" };
  const home = roster.filter((r) => String(r.household) === String(hits[0].household));
  return { members: home.map((r) => ({ number: String(r.number), name: String(r.name) })) };
}

// Forms in the manifest that still need adding: no verified upload, file present, fewer than 3 automatic tries.
function pendingPlan(manifest, roster, dir) {
  const plan = [], skipped = [];
  for (const e of Object.values((manifest && manifest.files) || {})) {
    if (!e || !e.file || /^\d{4}-\d{2}-\d{2} InsuranceWaiver(Adult|Minor)/.test(e.file)) continue; // the blank forms
    const done = Array.isArray(e.upload) && e.upload.some((u) => u && u.verified);
    if (done || (e.autoTries || 0) >= 3 || !fs.existsSync(path.join(dir, e.file))) continue;
    const r = matchForm(e.file, roster);
    if (r.members) plan.push({ file: e.file, members: r.members }); else skipped.push({ file: e.file, reason: r.skip });
  }
  return { plan, skipped };
}

// Redacts the matched forms and uploads them (waivers_redact.py, waivers-upload.js). Returns { tried, ok, note }.
function runAuto(dir, roster, env) {
  const mf = path.join(dir, "waivers-manifest.json");
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(mf, "utf8")); } catch (e) { return { tried: 0, ok: true, note: "" }; }
  const { plan } = pendingPlan(manifest, roster, dir);
  if (!plan.length) return { tried: 0, ok: true, note: "" };
  for (const e of Object.values(manifest.files)) if (plan.some((p) => p.file === e.file)) e.autoTries = (e.autoTries || 0) + 1;
  fs.writeFileSync(mf, JSON.stringify(manifest, null, 2));
  const opt = { encoding: "utf8", windowsHide: true, timeout: 40 * 60000, env: Object.assign({}, env || process.env, { PYTHONIOENCODING: "utf-8" }) };
  const red = cp.spawnSync((env && env.MEMBERSHIP_PYTHON) || "python", [path.join(__dirname, "waivers_redact.py")].concat(plan.map((p) => path.join(dir, p.file)), ["--out", path.join(dir, "Redacted")]), opt);
  if (red.status !== 0) return { tried: plan.length, ok: false, note: "The forms could not be redacted." };
  // The redactor copies a form whose credit card box it cannot find UNCHANGED (owner's rule: every form is attached as received); a form with no copy at all is still held.
  const ready = plan.filter((p) => fs.existsSync(path.join(dir, "Redacted", p.file)));
  const held = plan.length - ready.length;
  const heldNote = held ? held + " form(s) were not uploaded: the credit card box could not be found, so a person has to black it out." : "";
  if (!ready.length) return { tried: plan.length, ok: false, note: heldNote };
  const planFile = path.join(dir, "upload-plan-auto.json");
  fs.writeFileSync(planFile, JSON.stringify(ready, null, 2));
  const up = cp.spawnSync("node", [path.join(__dirname, "waivers-upload.js"), "--plan", planFile], opt);
  return { tried: plan.length, ok: up.status === 0 && !held, note: [heldNote, up.status === 0 ? "" : "Some forms could not be added to member profiles (see the log on the club computer)."].filter(Boolean).join(" ") };
}

// After forms were added in this run, bring each found email's member names and profile ids up to date from the manifest
// (the download printed them before the upload ran). Same text as waivers_download.py: "Name (number)", or "waiting: file".
function refreshEmailList(emailList, manifest) {
  const entries = Object.values((manifest && manifest.files) || {});
  for (const e of emailList || []) {
    if (!e.messageId) continue;
    const mine = entries.filter((x) => x && x.messageId === e.messageId);
    if (!mine.length) continue;
    const members = [], profiles = {}, files = [];
    for (const x of mine) {
      if (x.file && !files.includes(x.file)) files.push(x.file);
      const ok = (Array.isArray(x.upload) ? x.upload : []).filter((u) => u && u.verified);
      for (const u of ok) if (/^\d+$/.test(String(u.memberId || ""))) profiles[`${u.name} (${u.number})`] = String(u.memberId);
      for (const n of ok.length ? ok.map((u) => `${u.name} (${u.number})`) : ["waiting: " + (x.file || "")]) if (!members.includes(n)) members.push(n);
    }
    e.members = members.slice(0, 20); e.profiles = profiles; if (files.length) e.files = files.slice(0, 20);
  }
  return emailList;
}

module.exports = { parseFormName, matchForm, pendingPlan, runAuto, refreshEmailList };
