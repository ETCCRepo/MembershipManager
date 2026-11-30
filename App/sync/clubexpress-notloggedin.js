// Exports the ClubExpress "Members who have not logged in" report as a CSV, using the signed-in dedicated Chrome profile.
//
// Path (found in the live admin UI 2026-11-30): Control Panel -> Website tab -> Reports -> Website Traffic
// (report group 4) -> "Members who have not logged in" (report 73) -> Date Options: All Records -> Output: CSV.
// Steps 1-2 of that wizard are WebForms postbacks on www.etccwebsite.com and are posted directly (as the roster export
// does). The final "Run Report" is a GET to reports.clubexpress.com, which refuses headless Chrome (403), so this runs a
// VISIBLE Chrome window and lets that real browser open the report address itself -- nothing is disguised. A window
// therefore appears briefly on the club computer while it runs (the scheduled task runs only while the user is signed in).
//
// Columns returned (2026-11-30): Name, Location, Email, Phone, Join Date, Exp Date, Last Renewal. No member number,
// so the website matches rows to the roster by email.
//
//   node sync/clubexpress-notloggedin.js            export to the default folder
const fs = require("fs");
const path = require("path");
const { LoginError, openContext, readPeopleTab, BASE, CLUB_ID } = require("./clubexpress-common");

const REPORT_GROUP = "4";  // Website Traffic
const REPORT_ID = "73";    // Members who have not logged in
const DATE_OPTION = "1";   // All Records
const OUTPUT_CSV = "19";   // CSV (unformatted)

function dateStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate());
}

// The current wizard step's form as a browser would submit it. finalStep drops what the page's own submitIt() removes.
function formFields(page, finalStep) {
  return page.evaluate((finalStep) => {
    const f = document.forms[0];
    if (!f) return null;
    const fields = {};
    for (const el of f.elements) {
      if (!el.name || el.disabled) continue;
      if (finalStep && /^(__VIEWSTATE|__EVENTARGUMENT|__EVENTTARGET|script_manager_TSM|style_sheet_manager_TSSM|report_group_id|report_id|submit_step|next_step)/.test(el.name)) continue;
      if (finalStep && el.type === "hidden" && !el.hasAttribute("value")) continue;
      if ((el.type === "radio" || el.type === "checkbox") && !el.checked) continue;
      if (el.type === "button" || el.type === "submit" || el.type === "file") continue;
      fields[el.name] = el.value;
    }
    return fields;
  }, finalStep);
}

async function postStep(page, url, fields, expect) {
  const res = await page.request.post(url, { form: fields, timeout: 120000 });
  const html = await res.text();
  if (res.status() !== 200 || !expect.test(html)) throw new Error("The report wizard did not reach the next step (HTTP " + res.status() + ") -- ClubExpress may have changed it.");
  await page.setContent(html.replace(/<script[\s\S]*?<\/script>/gi, ""));
}

async function exportNotLoggedInCsv({ destDir, log }) {
  const context = await openContext({ headless: false });
  try {
    const page = await context.newPage();
    log("Opening ClubExpress for the not-logged-in report (a Chrome window will appear briefly)");
    const tab = await readPeopleTab(page);
    if (!tab.live) throw new LoginError("ClubExpress is signed out -- run:  node sync\\clubexpress-login.js  and sign in WITH \"Remember Me\" ticked.");

    const wizard = BASE + "/popup.aspx?page_id=128&club_id=" + CLUB_ID + "&&report_group_id=" + REPORT_GROUP + "&cpanel=1";
    await page.goto(wizard, { waitUntil: "load", timeout: 60000 });
    const f1 = await formFields(page, false);
    if (!f1 || !(await page.$("#report_list option[value='" + REPORT_ID + "']"))) throw new Error("The \"Members who have not logged in\" report was not found -- ClubExpress may have changed it.");
    Object.assign(f1, { "ctl00$report_list": REPORT_ID, report_id: REPORT_ID, __EVENTTARGET: "ctl00$run_button", __EVENTARGUMENT: "" });
    await postStep(page, wizard, f1, /date_option/);
    const f2 = await formFields(page, false);
    Object.assign(f2, { date_option: DATE_OPTION, __EVENTTARGET: "ctl00$run_button", __EVENTARGUMENT: "" });
    await postStep(page, wizard, f2, /output_format/);
    const f3 = await formFields(page, true);
    f3.output_format = OUTPUT_CSV;
    const url = "https://reports.clubexpress.com/create_report.ashx?" + new URLSearchParams(f3).toString();

    const page2 = await context.newPage();
    const download = page2.waitForEvent("download", { timeout: 180000 });
    await page2.goto(url, { timeout: 180000 }).catch(() => { /* a download aborts the navigation; that is expected */ });
    const d = await download.catch(() => null);
    if (!d) throw new Error("ClubExpress did not return the report file -- " + (await page2.innerText("body").catch(() => "")).replace(/\s+/g, " ").slice(0, 100));
    fs.mkdirSync(destDir, { recursive: true });
    const destPath = path.join(destDir, "not-logged-in-" + dateStamp() + ".csv");
    await d.saveAs(destPath);
    log("Exported the not-logged-in report -> " + path.basename(destPath));
    return destPath;
  } finally {
    await context.close().catch(() => {});
  }
}

module.exports = { exportNotLoggedInCsv };

if (require.main === module) {
  exportNotLoggedInCsv({
    destDir: process.env.MEMBERSHIP_NLI_DIR || "Z:/Backup/ETCC/Membership/Members Not Logged In",
    log: (m) => console.log(m),
  }).then(() => process.exit(0)).catch((e) => { console.error("FAILED: " + e.message); process.exit(1); });
}
