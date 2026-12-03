// Takes the picture for the periodic Dashboard email: opens the live Dashboard in a throwaway Chrome (NOT the ClubExpress
// profile, so it never collides with the member sync) through the one-time render link the website handed out, and returns
// a PNG of the page without the footer.
//
//   node sync/dashboard-screenshot.js --url http://localhost:8080 --token <render token> --out dashboard.png
//
// (that form is for testing; the sync task calls captureDashboard() itself.)
const fs = require("fs");
const { chromium } = require("playwright-core");

const WIDTH = 1500;   // CSS pixels: wide enough for the Dashboard's two columns side by side (each needs 620px)
const SCALE = 1.25;   // sharper picture for phones and large screens

async function captureDashboard({ siteUrl, renderToken, view = "dashboard", width = WIDTH, scale = SCALE, log = () => {}, onFigures = () => {} }) {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: scale });
    const page = await context.newPage();
    await page.goto(siteUrl.replace(/\/+$/, "") + "/?render=" + encodeURIComponent(renderToken), { waitUntil: "load", timeout: 60000 });
    try {
      await page.waitForSelector(".kpi", { timeout: 30000 });
    } catch (e) {
      throw new Error("the Dashboard did not appear (the one-time link may have expired, or no members are loaded yet)");
    }
    // The Membership email is the Monthly Meeting tab as it opens: last month, with its sections collapsed.
    if (view === "membership") {
      await page.click('.tab:has-text("Monthly Meeting")');
      await page.waitForSelector(".meeting-view .kpi", { timeout: 15000 });
    }
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.waitForTimeout(1500); // let the charts finish drawing
    // The footer is fixed to the bottom of the window, so a full-page picture would draw it across the middle; the menu
    // button does nothing in an email.
    await page.addStyleTag({ content: "footer.app-footer, .hamburger-btn, .hdr-menu, .hdr-nav-backdrop { display: none !important; }" });
    const height = await page.evaluate(() => {
      const wrap = document.querySelector(".wrap");
      return Math.ceil(wrap.getBoundingClientRect().bottom + window.scrollY) + 16;
    });
    // The members renewal percentage, as shown on the card, for {{percent}} in the email wording.
    const percent = await page.evaluate(() => {
      const card = Array.from(document.querySelectorAll(".kpi")).find((c) => /renewed during the renewal period/i.test((c.querySelector(".kpi-label") || {}).textContent || ""));
      const m = card && /(\d+(?:\.\d+)?)%/.exec(card.querySelector(".kpi-value").textContent);
      return m ? m[1] + "%" : "";
    });
    onFigures({ percent });
    await page.mouse.move(0, 0); // no hover highlight in the picture
    log("Page ready (" + width + " x " + height + ").");
    return await page.screenshot({ type: "png", fullPage: true, clip: { x: 0, y: 0, width, height } });
  } finally {
    await browser.close().catch(() => {});
  }
}

module.exports = { captureDashboard, WIDTH };

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (n) => { const i = args.indexOf(n); return i === -1 ? null : args[i + 1]; };
  const url = opt("--url"), token = opt("--token"), out = opt("--out") || "dashboard.png";
  if (!url || !token) { console.error("Usage: node sync/dashboard-screenshot.js --url <site> --token <render token> [--out file.png]"); process.exit(2); }
  captureDashboard({ siteUrl: url, renderToken: token, view: opt("--view") || "dashboard", log: console.log })
    .then((png) => { fs.writeFileSync(out, png); console.log("Wrote " + out + " (" + Math.round(png.length / 1024) + " KB)"); })
    .catch((e) => { console.error("FAILED: " + e.message); process.exit(1); });
}
