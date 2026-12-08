/* build.js — inline src + assets into a single self-contained ETCCMembership.html,
 * the same way the CarShow app's build.js produces ETCCCarShow.html.
 * Usage: node build.js [outputPath]
 *
 * The output carries NO member data: deploy/index.php injects the current
 * members-data.json into it on every request (see deploy/README.md).
 */
var fs = require("fs");
var path = require("path");

var HERE = __dirname;
function read(p) { return fs.readFileSync(path.join(HERE, p), "utf8"); }
// Prevent a stray "</script>" in source text from closing our script tag.
function safeJs(s) { return s.replace(/<\/script>/gi, "<\\/script>"); }

var logoDataUri = "data:image/png;base64," + fs.readFileSync(path.join(HERE, "assets/ETCClogoWhiteBackground.png")).toString("base64");

var css = read("src/styles.css");
var scripts = [
  "var MEMBERSHIP_JOB_FIXES = " + JSON.stringify(JSON.parse(read("deploy/job-fixes.json"))) + ";",
  read("src/logic.js"),
  read("src/csvimport.js"),
  read("src/reports.js"),
  read("src/charts.js"),
  read("src/app.js")
].map(safeJs);

// Version: YYYY.MM.DD.HH.MM - the build date and 24-hour time (America/New_York), stamped into the footer.
// version.json remembers the last one. MEMBERSHIP_VERSION=2026.10.19.14.05 uses exactly that version for one
// build; MEMBERSHIP_NO_BUMP=1 builds without recording a version (previews).
var VERSION_PATH = path.join(HERE, "version.json");
var builtAt = new Date();
var parts = {};
new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
  .formatToParts(builtAt).forEach(function (p) { parts[p.type] = p.value; });
var override = (process.env.MEMBERSHIP_VERSION || "").trim();
if (override && !/^\d{4}(\.\d{2}){4}$/.test(override)) throw new Error('MEMBERSHIP_VERSION must look like "2026.10.19.14.05" (got "' + override + '").');
var versionString = override || [parts.year, parts.month, parts.day, parts.hour, parts.minute].join(".");
if (!process.env.MEMBERSHIP_NO_BUMP) {
  fs.writeFileSync(VERSION_PATH, JSON.stringify({ version: versionString, lastBuilt: builtAt.toISOString() }, null, 2) + "\n");
}

var html =
'<!DOCTYPE html>\n' +
'<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
'<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
'<meta name="color-scheme" content="light">\n' +
'<title>ETCC Membership</title>\n' +
'<link rel="icon" type="image/png" href="ETCClogoWhiteBackground.png">\n' +
'<link rel="apple-touch-icon" href="ETCClogoWhiteBackground.png">\n' +
'<style>\n' + css + '\n</style>\n</head>\n<body>\n' +
'<header class="app">\n' +
'  <div class="hdr-left"><img src="' + logoDataUri + '" alt="ETCC Logo" class="hdr-logo"></div>\n' +
'  <div class="hdr-center"><h1>Membership Manager</h1></div>\n' +
'  <div class="hdr-right"></div>\n' +
'</header>\n' +
'<div class="wrap">\n' +
'  <div id="app"></div>\n' +
'</div>\n' +
'<div id="detailHost"></div>\n' +
'<div id="listHost"></div>\n' +
'<div id="chartPageHost"></div>\n' +
'<footer class="app-footer">\n' +
'  <div class="footer-credit">v' + versionString +
' &middot; Website by <a href="https://businesswebexpress.com" target="_blank" rel="noopener">Business Web Express</a>' +
' &middot; &copy; 2026 East Tennessee Corvette Club &middot; Knoxville, TN &middot; <a href="mailto:etccwebsite.webmanager@gmail.com">etccwebsite.webmanager@gmail.com</a></div>\n' +
'</footer>\n' +
scripts.map(function (s) { return '<script>\n' + s + '\n</script>'; }).join("\n") +
'\n</body>\n</html>\n';

var out = process.argv[2] || path.join(HERE, "ETCCMembership.html");
fs.writeFileSync(out, html);
console.log("Wrote " + out + " (" + Math.round(Buffer.byteLength(html) / 1024) + " KB)");

// The one-file install and remove downloads (Admin -> Run on another PC): a .cmd that runs the PowerShell inside it,
// carrying the sync code. Code only: never a secret, token or member file. developer.php serves it to Admin only.
var PC_FILES = ["package.json", "package-lock.json", "src/csvimport.js",
  "sync/clubexpress-common.js", "sync/clubexpress-login.js", "sync/clubexpress-members.js", "sync/clubexpress-notloggedin.js",
  "sync/dashboard-screenshot.js", "sync/sync-members.js",
  "sync/waivers-job.js", "sync/waivers-backfill.js", "sync/waivers_download.py", "sync/waivers-onedrive.js", "sync/waivers-upload.js", "sync/waivers_redact.py", "sync/run-hidden-desktop.ps1", "sync/install-scheduled-task.ps1", "sync/set-token.ps1", "sync/waivers-auto.js", "sync/waiver-open.ps1", "sync/register-waiver-link.ps1", "sync/waiver-card-template.png"];
function pcCmd(body) {
  return [
  "@echo off",
  'set "ETCC_SETUP=%~f0"',
  'powershell -NoProfile -ExecutionPolicy Bypass -Command "$t = [IO.File]::ReadAllText($env:ETCC_SETUP); Invoke-Expression $t.Substring($t.IndexOf(\'#:POWER\' + \'SHELL:#\'))"',
  "pause",
  "exit /b",
  "#:POWERSHELL:#"
  ].concat(body).join("\n").replace(/\r?\n/g, "\r\n");
}
var pcSetup = pcCmd(["$Version = '" + versionString + "'", "$Files = [ordered]@{"].concat(PC_FILES.map(function (f) {
  return "  '" + f + "' = '" + fs.readFileSync(path.join(HERE, f)).toString("base64") + "'";
}), ["}", read("sync/setup-pc.ps1")]));
if (!process.argv[2]) {
  fs.writeFileSync(path.join(HERE, "deploy/pc-setup.bundle"), pcSetup);
  fs.writeFileSync(path.join(HERE, "deploy/pc-remove.bundle"), pcCmd([read("sync/remove-pc.ps1")]));
}
