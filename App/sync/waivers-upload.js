// Attaches redacted waiver PDFs to ClubExpress member profiles, then signs back in with a fresh browser and verifies
// each one by downloading it again and comparing it byte for byte.
//
//   node sync/waivers-upload.js [--plan "Z:\Backup\ETCC\Insurance Waivers\upload-plan.json"] [--verify-only]
//
// Plan: [{ "file": "<name in the Redacted folder>", "members": [{ "number": "100", "name": "Jane Doe" }] }]
// The plan is written after a person has matched each form to its signer(s) and looked at the redacted copy; this
// script does not guess members. It never deletes or replaces: a member who already has some other waiver is
// reported and left alone. Uses the saved ClubExpress sign-in (see clubexpress-login.js) in a Chrome window kept off the screen,
// because the upload popups do not work headless.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const c = require("./clubexpress-common");

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const PLAN = arg("--plan", "Z:\\Backup\\ETCC\\Insurance Waivers\\upload-plan.json");
const ROOT = path.dirname(PLAN);
const REDACTED = path.join(ROOT, "Redacted"); // the only folder uploads come from: originals hold card data
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const siteName = (f) => f.replace(/\s+/g, "_");
const page511 = (id) => `${c.BASE}/content.aspx?page_id=511&club_id=${c.CLUB_ID}&mm=s&member_id=${id}&actr=3`;
const go = async (p, url) => { await p.goto(url, { waitUntil: "load", timeout: 60000 }); await p.waitForTimeout(5000); };

async function open() {
  // The popups need a real (not headless) window, so it is parked far off the screen. --show brings it into view.
  const hidden = process.argv.includes("--show") ? [] : ["--window-position=-32000,-32000", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"];
  const context = await c.openContext({ headless: false, args: hidden });
  if (!(await c.sessionIsLive(context))) { await context.close(); throw new c.LoginError("Not signed in to ClubExpress. Run: node sync/clubexpress-login.js"); }
  const page = await context.newPage();
  await page.goto(c.CONTROL_PANEL_URL, { waitUntil: "domcontentloaded" });
  return { context, page };
}

// People Manager search by member number; the one result must also carry the expected last name.
async function findMemberId(page, { number, name }) {
  await go(page, `${c.BASE}/content.aspx?page_id=75&club_id=${c.CLUB_ID}&actr=3`);
  const repeater = "#ctl00_ctl00_people_panel_search_filter_repeater_ctl01_";
  // ClubExpress remembers the last search. Reset Search brings the default filters back.
  const select = page.locator(repeater + "filter_type_dropdown");
  for (let i = 0; i < 2; i++) {
    if (await select.isVisible()) break;
    if (i === 0) await page.getByText(/(Show|Hide) Search/i).first().click().catch(() => {});
    else await page.click("#ctl00_ctl00_people_panel_search_reset_button");
    await page.waitForTimeout(5000);
  }
  if (!(await select.isVisible())) {
    await page.screenshot({ path: path.join(ROOT, "search-problem.png") });
    throw new Error("the member search fields did not appear (see search-problem.png)");
  }
  await page.selectOption(repeater + "filter_type_dropdown", { label: "Member Number" });
  await page.waitForTimeout(4000);
  const box = page.locator("input[type=text][id*=filter_repeater_ctl01]").first();
  await box.fill(String(number));
  await box.press("Tab");
  await page.click("#ctl00_ctl00_people_panel_search_search_button");
  await page.waitForTimeout(6000);
  const found = await page.evaluate(() => {
    const links = [...document.querySelectorAll("a[id*=member_repeater_profile_link]")];
    return links.map((a) => ({ href: a.getAttribute("href"), row: (a.closest("tr") || document.body).innerText.replace(/\s+/g, " ") }));
  });
  const last = name.trim().split(/\s+/).pop().toLowerCase();
  if (found.length !== 1 || !found[0].row.toLowerCase().includes(last) || !new RegExp(`\\b${number}\\b`).test(found[0].row)) {
    throw new Error(`member ${number} did not come up as ${name} (${found.length} result(s))`);
  }
  return /member_id=(\d+)/.exec(found[0].href)[1];
}

const listedFiles = (page) => page.evaluate(() => [...document.querySelectorAll(".attachment-filename")].map((e) => e.innerText.replace(/^[\s*]+/, "").trim()));

async function upload(page, memberId, src) {
  await go(page, page511(memberId));
  const files = await listedFiles(page);
  if (files.includes(siteName(path.basename(src)))) return "already attached";
  if (files.length) throw new Error("already has a different waiver: " + files.join(", "));
  await page.click("[id*=attachment_repeater_upload_link]");
  await page.waitForTimeout(6000);
  const popup = page.frames().find((f) => /page_id=512/.test(f.url()));
  if (!popup) throw new Error("the upload popup did not open");
  await popup.setInputFiles("#ctl00_uploadfile0", src);
  await page.waitForTimeout(2000);
  await popup.click("#ctl00_ok_button");
  await page.waitForTimeout(12000);
  return "uploaded";
}

async function verify(context, page, memberId, src) {
  await go(page, page511(memberId));
  const index = (await listedFiles(page)).indexOf(siteName(path.basename(src)));
  if (index < 0) throw new Error("the file is not listed on the profile");
  const [viewer] = await Promise.all([
    context.waitForEvent("page", { timeout: 45000 }),
    page.evaluate((i) => document.querySelectorAll("a.view-file")[i].click(), index),
  ]);
  try {
    await viewer.waitForURL(/member_attachments/, { timeout: 45000 });
    const res = await context.request.get(viewer.url());
    if (!res.ok()) throw new Error("download failed with HTTP " + res.status());
    if (sha(await res.body()) !== sha(fs.readFileSync(src))) throw new Error("the downloaded file differs from the one uploaded");
  } finally {
    await viewer.close().catch(() => {});
  }
}

(async () => {
  const plan = JSON.parse(fs.readFileSync(PLAN, "utf8"));
  const jobs = plan.flatMap((p) => p.members.map((m) => ({ ...m, file: p.file, src: path.join(REDACTED, path.basename(p.file)) })));
  for (const j of jobs) if (!fs.existsSync(j.src)) throw new Error("No redacted copy: " + j.src);

  // One browser per member: after a search, ClubExpress does not offer the search fields again in the same window.
  const inBrowser = async (work) => {
    const { context, page } = await open();
    try { return await work(context, page); } finally { await context.close(); }
  };

  if (!process.argv.includes("--verify-only")) {
    for (const j of jobs) {
      try { await inBrowser(async (context, page) => { j.memberId = await findMemberId(page, j); j.result = await upload(page, j.memberId, j.src); }); }
      catch (e) { j.error = e.message.split("\n")[0]; }
      console.log(`${j.name} (${j.number}): ${j.error || j.result}`);
    }
  }

  console.log("Signing in again to verify...");
  for (const j of jobs) {
    if (j.error) continue;
    try {
      if (!j.memberId) await inBrowser(async (context, page) => { j.memberId = await findMemberId(page, j); });
      await inBrowser((context, page) => verify(context, page, j.memberId, j.src)); // a new sign-in after the upload
      j.verified = true;
    } catch (e) { j.error = e.message.split("\n")[0]; }
    console.log(`${j.name} (${j.number}): ${j.verified ? "VERIFIED" : "FAILED - " + j.error}`);
  }

  const manifestPath = path.join(ROOT, "waivers-manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  for (const entry of Object.values(manifest.files)) {
    const mine = jobs.filter((j) => j.file === entry.file);
    if (mine.length) entry.upload = mine.map((j) => ({ number: j.number, name: j.name, verified: !!j.verified, error: j.error || null, checkedAt: new Date().toISOString() }));
  }
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const good = jobs.filter((j) => j.verified);
  const bad = jobs.filter((j) => !j.verified);
  const emails = new Set(Object.values(manifest.files).filter((e) => plan.some((p) => p.file === e.file)).map((e) => e.messageId));
  const lines = [
    `Waiver run ${new Date().toLocaleString("en-US", { timeZone: "America/New_York" })}`,
    `Forms read from email: ${plan.length} (from ${emails.size} email(s))`,
    `Forms attached and verified on the website: ${new Set(good.map((j) => j.file)).size}`,
    `Member profiles verified: ${good.length} of ${jobs.length}`,
    ...good.map((j) => `  ${j.name} (${j.number}) - ${j.file}`),
    `Not verified: ${bad.length}`,
    ...bad.map((j) => `  ${j.name} (${j.number}) - ${j.file}: ${j.error}`),
  ];
  console.log("\n" + lines.join("\n"));
  fs.writeFileSync(path.join(ROOT, "last-run-report.txt"), lines.join("\r\n") + "\r\n");
  if (bad.length) process.exit(1);
})().catch((e) => { console.error("Waiver upload failed: " + e.message.split("\n")[0]); process.exit(1); });
