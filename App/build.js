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
