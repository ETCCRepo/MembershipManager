// Downloads everything in an "anyone with the link" OneDrive folder as one zip, in a fresh headless Chrome with no
// sign-in. Called by waivers_download.py:  node waivers-onedrive.js <share url> <zip path>
const { chromium } = require("playwright-core");

(async () => {
  const [url, zipPath] = process.argv.slice(2);
  if (!/^https:\/\/1drv\.ms\//i.test(url || "") || !zipPath) throw new Error("usage: waivers-onedrive.js <https://1drv.ms/...> <zip path>");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await (await browser.newContext({ acceptDownloads: true, viewport: { width: 1400, height: 1000 } })).newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    const noAccess = page.getByText(/you cannot access this document|sign in to (?:view|access)/i).first();
    const first = await Promise.race([page.getByText(/\.pdf$/i).first().waitFor({ timeout: 60000 }).then(() => "ok"), noAccess.waitFor({ timeout: 60000 }).then(() => "noaccess")]);
    if (first === "noaccess") throw new Error("OneDrive says the folder cannot be opened without signing in. Share it again as Anyone with the link can view");
    // With nothing selected the command bar's Download takes the whole folder.
    const button = page.getByRole("menuitem", { name: /^download$/i }).or(page.getByRole("button", { name: /^download$/i })).first();
    if (!(await button.isVisible().catch(() => false))) {
      await page.keyboard.press("Control+a");
    }
    await button.waitFor({ timeout: 20000 });
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 180000 }), button.click()]);
    await download.saveAs(zipPath);
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error("OneDrive download failed: " + e.message.split("\n")[0]); process.exit(1); });
