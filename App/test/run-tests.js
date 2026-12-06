/* Run with: node test/run-tests.js   (Node only; no PHP needed — the CSV
 * parsing, validation, matching and every metric live in src/*.js.) */
var assert = require("assert");
var fs = require("fs");
var path = require("path");
var L = require("../src/logic.js");
var I = require("../src/csvimport.js");
var R = require("../src/reports.js");

var passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok  " + name); }
  catch (e) { failed++; console.log("  FAIL " + name + "\n       " + e.message); }
}
function eq(a, b, msg) { assert.deepStrictEqual(a, b, msg); }

var NOW = new Date("2026-10-19T12:00:00Z");
var TODAY = "2026-10-19";

function load(file) {
  var bytes = fs.readFileSync(path.join(__dirname, "fixtures", file));
  var dec = I.decodeBytes(bytes);
  var rows = I.parseCsv(dec.text);
  var sug = I.suggestMapping(rows[0]);
  var built = I.buildMembers(rows, sug.mapping, { now: NOW });
  return { dec: dec, rows: rows, sug: sug, built: built, members: built.members };
}
var fx = load("clubexpress-sample.csv");
var members = fx.members;
function byLast(l) { return members.filter(function (m) { return m.lastName === l; }); }

console.log("CSV parsing");
test("handles quotes, embedded commas, embedded newlines, escaped quotes, CRLF and a missing final newline", function () {
  var rows = I.parseCsv('a,b,c\r\n1,"x, y","line1\nline2"\r\n"say ""hi""",,3');
  eq(rows, [["a", "b", "c"], ["1", "x, y", "line1\nline2"], ['say "hi"', "", "3"]]);
});
test("decodes UTF-8 (with or without BOM) and falls back to Windows-1252", function () {
  eq(I.decodeBytes(Buffer.from("\uFEFFJos\u00E9", "utf8")).text, "Jos\u00E9");
  var cp = I.decodeBytes(Buffer.from("Jos\xE9", "latin1"));
  eq([cp.text, cp.encoding], ["Jos\u00E9", "windows-1252"]);
});
test("reports replacement characters already present in the file", function () {
  assert.ok(fx.dec.replacementChars > 0);
});

console.log("Dates");
test("parses common formats to YYYY-MM-DD", function () {
  eq(I.parseDate("3/9/2025", 2026), "2025-03-09");
  eq(I.parseDate("12/21/2022", 2026), "2022-12-21");
  eq(I.parseDate("2024-03-05 10:15:00", 2026), "2024-03-05");
  eq(I.parseDate("Mar 5, 2024", 2026), "2024-03-05");
  eq(I.parseDate("03-05-2024", 2026), "2024-03-05");
});
test("two-digit years: up to the current year is 20xx, later is 19xx", function () {
  eq(I.parseDate("3/5/24", 2026), "2024-03-05");
  eq(I.parseDate("3/5/49", 2026), "1949-03-05");
});
test("rejects impossible or non-date values (no free-text like 'today')", function () {
  eq(I.parseDate("13/45/2024", 2026), "");
  eq(I.parseDate("2/30/2024", 2026), "");
  eq(I.parseDate("today", 2026), "");
  eq(I.parseDate("", 2026), "");
});

console.log("Column mapping (real ClubExpress headers)");
test("maps every required and key field, no required column missing", function () {
  eq(fx.sug.missingRequired, []);
  var h = fx.rows[0], m = fx.sug.mapping;
  eq(h[m.memberNumber], "member_number");
  eq(h[m.primaryMemberNumber], "primary_member_number");
  eq(h[m.email], "primary_email");
  eq(h[m.phone], "phone");
  eq(h[m.cellPhone], "cell_phone");
  eq(h[m.joinDate], "date_joined");
  eq(h[m.expirationDate], "expiration_date");
  eq(h[m.year], "Corvette Year");
});
test("reports missing required columns", function () {
  eq(I.suggestMapping(["Name", "Email"]).missingRequired, ["Last Name", "First Name"]);
});

console.log("Import: building and validating members");
test("rejects the nameless row and the exact duplicate row, with reasons", function () {
  eq(fx.built.rejected.length, 2);
  assert.ok(fx.built.rejected.some(function (r) { return /No first or last name/.test(r.reason); }));
  assert.ok(fx.built.rejected.some(function (r) { return /Duplicate of row 2/.test(r.reason); }));
  assert.strictEqual(members.length, fx.rows.length - 1 - 2);
});
test("accepts ragged rows (37 columns) alongside full 40-column rows", function () {
  assert.ok(fx.rows.some(function (r) { return r.length === 37; }));
  assert.ok(fx.rows.some(function (r) { return r.length === 40; }));
  assert.strictEqual(byLast("Sample1")[0].year, "" + byLast("Sample1")[0].year);
});
test("keeps ZIP+4 and text identifiers as text", function () {
  assert.ok(members.some(function (m) { return /^\d{5}-\d{4}$/.test(m.zip); }));
  eq(I.buildMembers([["last_name", "first_name", "zip", "member_number"], ["A", "B", "1234", "007"]], I.suggestMapping(["last_name", "first_name", "zip", "member_number"]).mapping, { now: NOW }).members[0].memberNumber, "007");
});
test("restores a ZIP's lost leading zero and flags it", function () {
  var h = ["last_name", "first_name", "zip"];
  var m = I.buildMembers([h, ["A", "B", "1234"]], I.suggestMapping(h).mapping, { now: NOW }).members[0];
  eq([m.zip, m.flags.indexOf("zipPadded") !== -1], ["01234", true]);
});
test("never stores credentials or sensitive personal columns", function () {
  var f = members[0].fields;
  ["login_name", "date_of_birth", "spouse_birthday", "anniversary", "gender", "pronoun_name"].forEach(function (k) { assert.ok(!(k in f), k); });
  assert.ok("primary_email" in f && "member_number" in f);
});
test("normalizes a membership type that lost its dash (U+FFFD)", function () {
  eq(byLast("Dashed")[0].membershipType, "ETCC Only - Single");
});
test("two different people sharing a member number are kept, flagged, with distinct keys", function () {
  var sh = members.filter(function (m) { return (m.flags || []).indexOf("sharedMemberNumber") !== -1; });
  eq(sh.length, 2);
  eq(new Set(sh.map(function (m) { return m.key; })).size, 2);
});
test("a member with no number is matched by name+ZIP and flagged", function () {
  var m = byLast("Numberless")[0];
  assert.ok(/^x:/.test(m.key));
  assert.ok(m.flags.indexOf("noMemberNumber") !== -1);
});
test("unreadable dates are kept raw, left blank, and flagged", function () {
  var m = byLast("Baddate")[0];
  eq([m.joinDate, m.joinDateRaw, m.flags.indexOf("badDate:joinDate") !== -1], ["", "13/45/2024", true]);
});
test("household comes from primary_member_number; role accounts are identified", function () {
  eq(byLast("Sample1").map(function (m) { return m.household; }), ["1001", "1001"]);
  eq(members.filter(function (m) { return m.isRole; }).length, 3);
});

console.log("Import: repeated imports and snapshot semantics");
test("first import adds everyone; importing the same file again changes nothing", function () {
  var first = I.diffAgainst([], members, "full");
  eq([first.added.length, first.updated.length, first.unchanged.length], [members.length, 0, 0]);
  var again = I.diffAgainst(members, load("clubexpress-sample.csv").members, "full");
  eq([again.added.length, again.updated.length, again.unchanged.length, again.notInFile.length], [0, 0, members.length, 0]);
});
test("a changed field is an update, not a new member", function () {
  var edited = JSON.parse(JSON.stringify(members));
  edited[0].email = "new@example.com";
  var d = I.diffAgainst(members, edited, "full");
  eq([d.added.length, d.updated.length, d.unchanged.length], [0, 1, members.length - 1]);
});
test("members missing from a FULL snapshot are reported but never treated as resigned", function () {
  var d = I.diffAgainst(members, members.slice(0, 10), "full");
  eq(d.notInFile.length, members.length - 10);
  eq(I.diffAgainst(members, members.slice(0, 10), "partial").notInFile.length, 0);
});
test("partial import merges; full import replaces", function () {
  var part = members.slice(0, 5).map(function (m) { var c = JSON.parse(JSON.stringify(m)); c.city = "Changed"; return c; });
  var merged = I.applyImport(members, part, "partial");
  eq(merged.length, members.length);
  eq(merged[0].city, "Changed");
  eq(I.applyImport(members, part, "full").length, 5);
});

console.log("CSV export safety");
test("formula-looking cells are neutralised and quotes/commas escaped", function () {
  eq(I.csvCell("=SUM(A1)"), "'=SUM(A1)");
  eq(I.csvCell("+1"), "'+1");
  eq(I.csvCell("-1"), "'-1");
  eq(I.csvCell("@cmd"), "'@cmd");
  eq(I.csvCell('a "b", c'), '"a ""b"", c"');
  eq(I.toCsv(["h"], [["=x"]]), "h\r\n'=x\r\n");
});

console.log("Reporting periods (timezone America/New_York, inclusive dates)");
test("today is computed in Eastern time, not UTC", function () {
  eq(R.todayET(new Date("2026-10-20T02:30:00Z")), "2026-10-19");
});
test("month arithmetic clamps to month end", function () {
  eq(R.addMonths("2026-03-31", -1), "2026-02-28");
  eq(R.addMonths("2024-03-31", -1), "2024-02-29");
});
test("rolling periods end today; calendar periods are whole completed months", function () {
  var r1 = R.period("1m", TODAY, "rolling");
  eq([r1.start, r1.end, r1.kind], ["2026-09-20", "2026-10-19", "rolling"]);
  var r3 = R.period("3m", TODAY, "calendar");
  eq([r3.start, r3.end, r3.kind], ["2026-07-01", "2026-09-30", "calendar"]);
  eq([r3.prevStart, r3.prevEnd], ["2026-04-01", "2026-06-30"]);
  var r12 = R.period("12m", TODAY, "rolling");
  eq([r12.start, r12.prevEnd], ["2025-10-20", "2025-10-19"]);
});
test("custom range is ordered and gets an equal-length prior period", function () {
  var c = R.period("custom", TODAY, "rolling", { start: "2026-03-10", end: "2026-03-01" });
  eq([c.start, c.end, c.prevEnd], ["2026-03-01", "2026-03-10", "2026-02-28"]);
  eq(R.daysBetween(c.prevStart, c.prevEnd), R.daysBetween(c.start, c.end));
});
test("'all' starts in 1958", function () { eq(R.period("all", TODAY, "rolling").start, "1958-01-01"); });
test("percent change is undefined (not infinity) when the prior period is zero", function () {
  eq(R.compare(5, 0).pct, null);
  eq(R.compare(0, 0).text, "no change (0 in both periods)");
  eq(R.compare(12, 10).text, "+2 (+20%)");
  eq(R.compare(5, 10).text, "-5 (-50%)");
});

console.log("Metrics");
var suspect = R.suspectJoinDates(members);
var peoplePool = R.pool(members, {});
test("role accounts are excluded from member counts by default", function () {
  eq(peoplePool.length, members.length - 3);
  eq(R.pool(members, { includeRoles: true }).length, members.length);
});
test("household unit counts one record per primary membership", function () {
  var hh = R.pool(members, { unit: "households" });
  eq(hh.length, new Set(peoplePool.map(function (m) { return m.household; })).size);
  assert.ok(hh.length < peoplePool.length);
  assert.ok(hh.every(function (m) { return m.memberLevel === "1"; }));
});
test("a block of members sharing one join date is flagged as a bulk-load date", function () {
  assert.ok(suspect["2022-12-21"] >= 40);
  eq(Object.keys(suspect), ["2022-12-21"]);
});
test("new-member counts leave out the bulk-load date and say how many", function () {
  var nm = R.newMembers(peoplePool, "2022-01-01", TODAY, suspect);
  assert.ok(nm.excludedBulkDate >= 40);
  assert.ok(nm.members.every(function (m) { return m.joinDate !== "2022-12-21"; }));
});
test("chart buckets and the supporting totals agree (monthly, yearly, period)", function () {
  var p = R.period("12m", TODAY, "rolling");
  var months = R.monthlyNew(peoplePool, p.start, p.end, suspect);
  var total = months.reduce(function (s, m) { return s + m.count; }, 0);
  eq(total, R.newMembers(peoplePool, p.start, p.end, suspect).members.length);
  eq(months.length, 13);
  eq(months.every(function (m) { return m.members.length === m.count; }), true);
  var years = R.yearlyNew(peoplePool, p.start, p.end, suspect);
  eq(years.map(function (y) { return y.label; }), ["2025", "2026"]);
  eq(years.reduce(function (s, y) { return s + y.count; }, 0), total);
  var wide = R.yearlyNew(peoplePool, "2023-01-01", TODAY, suspect);
  eq(wide.reduce(function (s, y) { return s + y.count; }, 0), R.newMembers(peoplePool, "2023-01-01", TODAY, suspect).members.length);
});
test("every distribution accounts for every member exactly once", function () {
  [function (m) { return m.status; }, function (m) { return m.membershipType; }, function (m) { return R.tenureBucket(m, TODAY, suspect); }, function (m) { return m.city; }]
    .forEach(function (fn) {
      var d = R.distribution(peoplePool, fn);
      eq(d.reduce(function (s, r) { return s + r.count; }, 0), peoplePool.length);
    });
  var capped = R.distribution(peoplePool, function (m) { return m.city; }, { top: 3 });
  eq(capped.reduce(function (s, r) { return s + r.count; }, 0), peoplePool.length);
});
test("tenure puts bulk-date and undated members in their own buckets", function () {
  var d = R.distribution(peoplePool, function (m) { return R.tenureBucket(m, TODAY, suspect); });
  var labels = d.map(function (r) { return r.label; });
  assert.ok(labels.indexOf("Bulk-import join date (tenure unknown)") !== -1);
  assert.ok(labels.indexOf("No join date") !== -1);
  eq(R.tenureBucket(byLast("Founder")[0], TODAY, suspect), "10+ years");
});
test("renewals: expired-but-active, due soon, and no-expiry (role) are separated", function () {
  var r = R.renewals(members, TODAY);
  eq(r.expiredStillActive.map(function (m) { return m.lastName; }), ["Lapsed"]);
  assert.ok(r.due30.concat(r.due60).concat(r.due90).some(function (m) { return m.lastName === "Soon"; }));
  eq(r.noExpiry.filter(function (m) { return m.isRole; }).length, 3);
});
test("anniversaries and long service ignore unreliable join dates", function () {
  var ls = R.longServing(peoplePool, TODAY, 10, suspect);
  eq(ls.map(function (m) { return m.lastName; }), ["Founder", "Veteran"]);
  var an = R.upcomingAnniversaries(peoplePool, "2026-03-01", 366, suspect);
  assert.ok(an.every(function (a) { return a.member.joinDate !== "2022-12-21"; }));
});
test("data-quality report lists the planted problems", function () {
  var dq = R.dataQuality(members, TODAY);
  function c(label) { return dq.filter(function (x) { return x.label === label; })[0].count; }
  eq(c("Active but past expiration"), 1);
  eq(c("Member number shared with another person"), 2);
  eq(c("No member number"), 1);
  eq(c("Unreadable date value"), 1);
});
test("household report: 2-person households count households, not people", function () {
  var s = R.householdSizes(peoplePool);
  var two = s.filter(function (r) { return r.key === "2"; })[0];
  eq(two.count * 2, two.members.length);
});

console.log("Households = distinct primary member numbers");
test("total counts distinct primary member numbers and agrees with the households pool", function () {
  eq(R.householdTotal(peoplePool), new Set(peoplePool.map(function (m) { return m.household; })).size);
  eq(R.householdTotal(peoplePool), R.pool(members, { unit: "households" }).length);
});
test("a household counts once, whole, however many of its members are in the list", function () {
  eq(R.householdTotal([{ household: "10", membershipType: "Couple" }]), 1);
  eq(R.householdTotal([{ household: "10", membershipType: "Couple" }, { household: "10", membershipType: "Couple" }, { household: "11", membershipType: "Single" }, { household: "12", membershipType: "ETCC Only - Single" }]), 3);
});
test("households by type adds up to the total; people column adds up to head-count", function () {
  var rows = R.householdsByType(peoplePool);
  eq(rows.reduce(function (a, r) { return a + r.count; }, 0), R.householdTotal(peoplePool));
  eq(rows.reduce(function (a, r) { return a + r.people; }, 0), peoplePool.length);
  var couple = rows.filter(function (r) { return r.label === "Couple"; })[0];
  eq(couple.count * 2, couple.people);
});
test("composition splits single and couple households", function () {
  var b = R.householdBreakdown(peoplePool);
  eq(b.singleHouseholds + b.coupleHouseholds, b.total);
  eq(b.total, R.householdTotal(peoplePool));
});
test("new households by month sum to the households among the new members (chart = table)", function () {
  var p = R.period("12m", TODAY, "rolling");
  var months = R.householdsMonthly(peoplePool, p.start, p.end, suspect);
  var nm = R.newMembers(peoplePool, p.start, p.end, suspect).members;
  eq(months.reduce(function (a, m) { return a + m.count; }, 0), R.householdTotal(nm));
  eq(months.reduce(function (a, m) { return a + m.people; }, 0), nm.length);
});

console.log("Server PHP (static checks; PHP itself is not installed here)");
test("every membership_* function and MEMBERSHIP_* constant the PHP uses is defined (a missing one is an HTTP 500 on that path)", function () {
  var r = require("./php-undefined-check.js").check(path.join(__dirname, "..", "deploy"));
  eq(r.problems, []);
  assert.ok(r.functions > 60 && r.files >= 10, "the checker should see the real deploy folder");
});

test("every deploy .php file starts with <?php (anything before it is printed at the top of the page)", function () {
  var dir = path.join(__dirname, "..", "deploy"), bad = [];
  fs.readdirSync(dir).filter(function (f) { return /\.php$/.test(f); }).forEach(function (f) {
    if (fs.readFileSync(path.join(dir, f), "utf8").replace(/^﻿/, "").indexOf("<?php") !== 0) bad.push(f);
  });
  eq(bad, []);
});

console.log("Daily sync script (sync/sync-members.js)");
test("a dry run on the synthetic export reads, checks and counts it, and sends nothing", function () {
  var cp = require("child_process");
  var out = cp.execFileSync(process.execPath, [path.join(__dirname, "..", "sync", "sync-members.js"), "--file", path.join(__dirname, "fixtures", "clubexpress-sample.csv"), "--dry-run"], { encoding: "utf8", env: Object.assign({}, process.env, { MEMBERSHIP_SYNC_TOKEN: "" }) });
  assert.ok(/Read 98 rows/.test(out), out);
  assert.ok(/96 people/.test(out) && /2 rejected rows/.test(out), out);
  assert.ok(/Dry run: nothing was sent/.test(out), out);
  assert.ok(!/ClubExpress for the not-logged-in/.test(out), "a dry run of a file must not open ClubExpress");
});
test("it refuses a file that is not a membership roster, with a plain-English reason", function () {
  var cp = require("child_process"), os = require("os");
  var tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mm-sync-")), "bad.csv");
  fs.writeFileSync(tmp, "Name,Email\nSomeone,a@example.com\n");
  var failed = false;
  try { cp.execFileSync(process.execPath, [path.join(__dirname, "..", "sync", "sync-members.js"), "--file", tmp, "--dry-run"], { encoding: "utf8", stdio: "pipe" }); }
  catch (e) { failed = true; assert.ok(/missing required columns/.test(String(e.stdout)), String(e.stdout)); assert.strictEqual(e.status, 1); }
  assert.ok(failed, "a non-roster file must fail");
  var small = path.join(path.dirname(tmp), "small.csv");
  fs.writeFileSync(small, "last_name,first_name,member_number\nA,B,1\nC,D,2\n");
  failed = false;
  try { cp.execFileSync(process.execPath, [path.join(__dirname, "..", "sync", "sync-members.js"), "--file", small, "--dry-run"], { encoding: "utf8", stdio: "pipe" }); }
  catch (e) { failed = true; assert.ok(/only 2 members/.test(String(e.stdout)), String(e.stdout)); }
  assert.ok(failed, "a tiny file must be refused as not the full roster");
});

console.log("Chart axes");
test("every y-axis tick is a whole number and covers the data, for bar and line ranges", function () {
  var savedWindow = global.window, savedDocument = global.document;
  global.window = {}; global.document = { createElementNS: function () { return { setAttribute: function () {}, appendChild: function () {} }; }, createElement: function () { return {}; } };
  try {
    delete require.cache[require.resolve("../src/charts.js")];
    require("../src/charts.js");
    var sc = global.window.MembershipCharts.intScale;
    [[0, 5, true], [0, 1, true], [0, 14, true], [0, 143, true], [0, 361, true], [0, 0.5, true], [176, 385, false], [290, 372, false], [2, 2, false], [216.5, 222, false], [0, 10000, true]].forEach(function (c) {
      var r = sc(c[0], c[1], c[2]), ticks = [];
      for (var v = r.min; v <= r.max + 1e-9; v += r.step) ticks.push(v);
      assert.ok(ticks.every(function (x) { return Math.floor(x) === x; }), JSON.stringify(c) + " -> " + ticks);
      assert.ok(r.min <= c[0] && r.max >= c[1] && ticks.length >= 2 && ticks.length <= 8, JSON.stringify(c));
    });
  } finally { global.window = savedWindow; global.document = savedDocument; if (savedWindow === undefined) delete global.window; if (savedDocument === undefined) delete global.document; }
});

console.log("Totals over time (current members by recorded join date)");
test("sample dates: weekly, month-end and year-end, always starting at the start and ending at the end", function () {
  eq(R.sampleDates("2026-09-20", "2026-10-19", "week"), ["2026-09-20", "2026-09-27", "2026-10-04", "2026-10-11", "2026-10-18", "2026-10-19"]);
  eq(R.sampleDates("2026-07-20", "2026-10-19", "month"), ["2026-07-20", "2026-07-31", "2026-08-31", "2026-09-30", "2026-10-19"]);
  eq(R.sampleDates("2016-10-20", "2026-10-19", "year").slice(0, 3), ["2016-10-20", "2016-12-31", "2017-12-31"]);
  eq(R.sampleDates("2024-12-31", "2026-10-19", "month")[1], "2025-01-31");
});
test("a total never decreases over time, and the last point is today's full roster (= Membership card)", function () {
  ["1m", "3m", "6m", "12m", "24m", "60m", "120m", "all"].forEach(function (k) {
    var p = R.period(k, TODAY, "rolling"), act = peoplePool.filter(R.isActive);
    var pts = R.totalsOverTime(act, p.start, p.end, R.granularityFor(k));
    for (var i = 1; i < pts.length; i++) { assert.ok(pts[i].members >= pts[i - 1].members, k); assert.ok(pts[i].households >= pts[i - 1].households - 1e-9, k); }
    eq([pts[pts.length - 1].members, pts[pts.length - 1].households], [act.length, R.householdTotal(act)]);
  });
});
test("counts follow the recorded join dates, a bulk-load date is a visible jump, and undated members only count today", function () {
  var ms = [{ joinDate: "2020-01-01", membershipType: "Single", household: "1" }, { joinDate: "2022-12-21", membershipType: "Couple", household: "2" }, { joinDate: "2022-12-21", membershipType: "Couple", household: "2" }, { membershipType: "Single", household: "3" }];
  var pts = R.totalsOverTime(ms, "2022-01-01", "2023-06-30", "year");
  eq(pts.map(function (x) { return x.date + ":" + x.members; }), ["2022-01-01:1", "2022-12-31:3", "2023-06-30:4"]);
  eq(pts.map(function (x) { return x.households; }), [1, 2, 3]);
});

console.log("Renewal status (renewed / left to renew / expired)");
test("renewal target is the year-end renewals are working toward (season starts Oct 1)", function () {
  eq(R.renewalTarget("2026-10-19"), "2027-12-31");
  eq(R.renewalTarget("2026-09-30"), "2026-12-31");
  eq(R.renewalTarget("2027-02-10"), "2027-12-31");
  eq(R.renewalTarget("2026-12-31"), "2027-12-31");
});
test("every member lands in exactly one renewal group; groups follow the dates", function () {
  var rs = R.renewalStatus(peoplePool, TODAY);
  eq(rs.target, "2027-12-31");
  eq(rs.renewed.length + rs.left.length + rs.expired.length + rs.noExpiry.length, peoplePool.length);
  eq(rs.renewed.map(function (m) { return m.lastName; }).sort(), ["Founder", "Honor", "Veteran"]);
  eq(rs.expired.map(function (m) { return m.lastName; }), ["Lapsed"]);
  assert.ok(rs.left.some(function (m) { return m.lastName === "Soon"; }));
  assert.ok(rs.left.every(function (m) { return m.expirationDate >= TODAY && m.expirationDate < "2027-12-31"; }));
});
test("renewal window follows the configured start/end, including a window that wraps the year-end", function () {
  var w = R.renewalWindow("2026-10-19", { start: "10-01", end: "12-31" });
  eq([w.start, w.end, w.open, w.target], ["2026-10-01", "2026-12-31", true, "2027-12-31"]);
  w = R.renewalWindow("2026-09-15", { start: "10-01", end: "12-31" });
  eq([w.start, w.end, w.open, w.target, w.nextStart], ["2025-10-01", "2025-12-31", false, "2026-12-31", "2026-10-01"]);
  var cfg = { start: "11-15", end: "01-31" };
  w = R.renewalWindow("2026-12-01", cfg); eq([w.start, w.end, w.open, w.target], ["2026-11-15", "2027-01-31", true, "2028-01-31"]);
  w = R.renewalWindow("2027-01-20", cfg); eq([w.start, w.end, w.open, w.target], ["2026-11-15", "2027-01-31", true, "2028-01-31"]);
  w = R.renewalWindow("2027-02-10", cfg); eq([w.start, w.end, w.open, w.target], ["2026-11-15", "2027-01-31", false, "2028-01-31"]);
  w = R.renewalWindow("2027-11-20", cfg); eq(w.target, "2029-01-31");
});
test("an invalid or missing configuration falls back to the defaults (Oct 1 - Dec 31)", function () {
  eq(R.renewalTarget("2026-10-19", { start: "13-45", end: "nope" }), "2027-12-31");
  eq(R.renewalTarget("2026-10-19"), "2027-12-31");
  eq(R.renewalTarget("2026-10-19", { start: "02-29", end: "12-31" }), "2027-12-31");
});
test("moving the start date moves the target: with start 11-01 it is still the current cycle on Oct 19", function () {
  eq(R.renewalTarget("2026-10-19", { start: "11-01", end: "12-31" }), "2026-12-31");
  var rs = R.renewalStatus(peoplePool, TODAY, { start: "11-01", end: "12-31" });
  eq(rs.target, "2026-12-31");
  assert.ok(rs.renewed.length > rs.left.length); // most members are paid through 12/31/2026
});
test("after the year-end passes, unrenewed members are expired and renewed ones are current", function () {
  var rs = R.renewalStatus([{ expirationDate: "2026-12-31" }, { expirationDate: "2027-12-31" }], "2027-02-01");
  eq([rs.expired.length, rs.renewed.length, rs.left.length], [1, 1, 0]);
});

console.log("Chart-page periods and buckets");
test("2-year and 10-year rolling periods", function () {
  var p2 = R.period("24m", TODAY, "rolling"), p10 = R.period("120m", TODAY, "rolling");
  eq([p2.start, p2.end, p2.label], ["2024-10-20", "2026-10-19", "Last 2 years (rolling)"]);
  eq([p10.start, p10.label], ["2016-10-20", "Last 10 years (rolling)"]);
});
test("bar width: weeks for a month, months up to 2 years, years beyond", function () {
  eq(["1m", "3m", "6m", "12m", "24m", "60m", "120m", "all"].map(R.granularityFor), ["week", "month", "month", "month", "month", "year", "year", "year"]);
});
test("every bucket size sums to the period total (chart = table), including weeks and years", function () {
  ["1m", "3m", "12m", "24m", "60m", "120m", "all"].forEach(function (k) {
    var p = R.period(k, TODAY, "rolling"), g = R.granularityFor(k);
    var b = R.bucketsNew(peoplePool, p.start, p.end, suspect, g);
    eq(b.reduce(function (a, x) { return a + x.count; }, 0), R.newMembers(peoplePool, p.start, p.end, suspect).members.length, k);
    eq(b.every(function (x) { return x.members.length === x.count; }), true);
  });
});
test("weekly buckets cover the range with no gaps; years drop leading empty years", function () {
  var p = R.period("1m", TODAY, "rolling"), w = R.bucketsNew(peoplePool, p.start, p.end, suspect, "week");
  eq(w[0].key, p.start);
  eq(w.length, 5);
  var y = R.bucketsNew(peoplePool, "1958-01-01", TODAY, suspect, "year");
  eq(y[0].label, "1958"); // the fixture has a real 1958 join
  var none = R.bucketsNew([{ joinDate: "2020-05-05", membershipType: "Single" }], "1958-01-01", TODAY, {}, "year");
  eq(none[0].label, "2020");
});

console.log("Monthly meeting periods (Wednesday after the first Tuesday through the next first Tuesday)");
test("first Tuesday of a month, including months starting on a Tuesday and year boundaries", function () {
  eq(R.firstTuesday(2026, 10), "2026-10-06");
  eq(R.firstTuesday(2026, 9), "2026-09-01"); // the 1st is itself a Tuesday
  eq(R.firstTuesday(2026, 12), "2026-12-01");
  eq(R.firstTuesday(2027, 1), "2027-01-05");
});
test("a period starts the Wednesday after one first Tuesday and ends on the next", function () {
  var p = R.meetingPeriodEndingIn(2026, 10);
  eq([p.start, p.end], ["2026-09-02", "2026-10-06"]);
  eq(new Date(p.start + "T00:00:00Z").getUTCDay(), 3); // Wednesday
  eq(new Date(p.end + "T00:00:00Z").getUTCDay(), 2);   // Tuesday
  var q = R.meetingPeriodEndingIn(2027, 1);
  eq([q.start, q.end], ["2026-12-02", "2027-01-05"]);
  eq(R.meetingPeriodAfter("2026-10-06").end, "2026-11-03");
  eq(R.meetingPeriodAfter("2026-10-06").start, "2026-10-07");
});
test("last month = latest period whose meeting day has arrived; in-progress period comes first", function () {
  var l = R.meetingPeriods("2026-10-19", 4);
  eq([l[0].start, l[0].end, l[0].inProgress], ["2026-10-07", "2026-11-03", true]);
  eq([l[1].start, l[1].end, l[1].completed], ["2026-09-02", "2026-10-06", true]);
  eq(l.length, 5);
});
test("on the meeting day the just-ended period is already 'last month'; the day after, the next has begun", function () {
  eq(R.meetingPeriods("2026-10-06", 2)[1].end, "2026-10-06");
  eq(R.meetingPeriods("2026-10-06", 2)[0].end, "2026-11-03");
  eq(R.meetingPeriods("2026-10-07", 2)[0].start, "2026-10-07");
  eq(R.meetingPeriods("2026-10-05", 2)[0].end, "2026-10-06"); // meeting still ahead
  eq(R.meetingPeriods("2026-10-05", 2)[1].end, "2026-09-01");
});
test("periods tile the calendar with no gaps or overlaps, across a year end", function () {
  var l = R.meetingPeriods("2027-01-20", 14);
  for (var i = 0; i < l.length - 1; i++) eq(R.addDays(l[i + 1].end, 1), l[i].start);
  assert.ok(l.some(function (p) { return p.end === "2027-01-05"; }) && l.some(function (p) { return p.end === "2026-12-01"; }));
});
test("members joined: the meeting day ending the period is included, the previous meeting day is not", function () {
  var p = R.meetingPeriodEndingIn(2026, 10);
  var ms = [["2026-09-01", "meetingBefore"], ["2026-09-02", "firstDay"], ["2026-10-06", "lastDay"], ["2026-10-07", "nextPeriod"]]
    .map(function (x) { return { joinDate: x[0], lastName: x[1], membershipType: "Single" }; });
  eq(R.newMembers(ms, p.start, p.end, {}).members.map(function (m) { return m.lastName; }), ["firstDay", "lastDay"]);
});
test("anniversaries and expirations inside a range, across the year end; no-expiry dates ignored", function () {
  var ms = [{ joinDate: "2020-12-20", lastName: "A" }, { joinDate: "2020-01-03", lastName: "B" }, { joinDate: "2025-12-20", lastName: "C" }, { joinDate: "2026-12-20", lastName: "D" }];
  var an = R.anniversariesInRange(ms, "2026-12-02", "2027-01-05", {});
  eq(an.map(function (a) { return a.member.lastName + a.years; }), ["A6", "C1", "B7"]);
  var ex = R.expiringInRange([{ expirationDate: "2026-11-15", lastName: "x" }, { expirationDate: "2066-01-01", lastName: "role" }, { expirationDate: "2026-12-01", lastName: "y" }], "2026-11-01", "2026-12-31", "2026-10-19");
  eq(ex.map(function (m) { return m.lastName; }), ["x", "y"]);
});

console.log("History: snapshots are the only source of totals over time");
var snaps = [
  { id: "a", date: "2026-01-01", mode: "full", people: 3, households: 2, keys: ["n:1", "n:2", "n:3"] },
  { id: "b", date: "2026-06-01", mode: "full", people: 3, households: 2, keys: ["n:1", "n:3", "n:4"] },
  { id: "p", date: "2026-07-01", mode: "partial", people: 1, households: 1, keys: ["n:9"] },
  { id: "c", date: "2026-10-01", mode: "full", people: 3, households: 2, keys: ["n:1", "n:2", "n:4"] }
];
test("partial imports never become points on the totals-over-time line", function () {
  eq(R.snapshotSeries(snaps).map(function (s) { return s.date; }), ["2026-01-01", "2026-06-01", "2026-10-01"]);
});
test("retention, new, lost and reactivated are derived from consecutive full snapshots", function () {
  var ch = R.snapshotChanges(snaps);
  eq(ch.length, 2);
  eq([ch[0].retained, ch[0].joined, ch[0].lost, ch[0].reactivated], [2, ["n:4"], ["n:2"], []]);
  eq([ch[1].retained, ch[1].joined, ch[1].lost, ch[1].reactivated], [2, [], ["n:3"], ["n:2"]]);
  eq(Math.round(ch[0].retentionPct), 67);
});
test("fewer than two full snapshots yields no movement figures", function () {
  eq(R.snapshotChanges(snaps.slice(0, 1)), []);
});

test("a person listed twice (Dropped and Active) keeps the Active row", function () {
  var rows = I.parseCsv(["last_name,first_name,member_number,status", "A,B,1,Dropped", "A,B,1,Active", "C,D,2,Active", "C,D,2,Dropped"].join(String.fromCharCode(10)));
  var out = I.buildMembers(rows, I.suggestMapping(rows[0]).mapping, { now: NOW });
  eq([out.members.map(function (m) { return m.status; }), out.rejected.length], [["Active", "Active"], 2]);
});

console.log("Renewal rate (Renewals tab)");
var CFG = { start: "10-01", end: "12-31", autoRenew: "10-01" };
test("cycle dates: window, target and auto-renewal cutoff", function () {
  eq(R.cycleForYear(2026, CFG), { year: 2026, start: "2026-10-01", end: "2026-12-31", target: "2027-12-31", cutoff: "2026-10-01" });
});
test("a year can have its own start and end dates", function () {
  var c = R.cycleForYear(2024, { start: "10-01", end: "12-31", autoRenew: "10-01", years: { 2024: { start: "11-15", end: "01-31" } } });
  eq([c.start, c.end, c.target], ["2024-11-15", "2025-01-31", "2026-01-31"]);
  eq(R.cycleForYear(2025, { years: { 2024: { start: "11-15", end: "01-31" } } }).start, "2025-10-01");
});
test("pool excludes roles, later joiners and earlier lapses; renewed = expires on/after the target", function () {
  var c = R.cycleForYear(2025, CFG), ms = [
    { expirationDate: "2026-12-31", joinDate: "2020-01-01" },                 // renewed
    { expirationDate: "2025-12-31", joinDate: "2020-01-01" },                 // not renewed
    { expirationDate: "2026-12-31", joinDate: "2025-10-02" },                 // joined after cutoff: out
    { expirationDate: "2024-12-31", joinDate: "2020-01-01" },                 // lapsed earlier: out
    { expirationDate: "2026-12-31", joinDate: "2020-01-01", isRole: true },   // role: out
    { expirationDate: "2025-12-31", joinDate: "2025-10-01" }                  // joined on the cutoff: in, not renewed
  ];
  var r = R.renewalRate(ms, c, "2027-03-01");
  eq([r.pool.length, r.renewed.length, r.left.length, r.pct], [3, 1, 2, 1 / 3 * 100]);
});
test("history: members on the snapshot date vs the day before renewals start, leaving out later joiners, roles and earlier lapses", function () {
  var ms = [
    { expirationDate: "2026-12-31", joinDate: "2019-01-01" },                 // on both dates
    { expirationDate: "2025-12-31", joinDate: "2019-01-01" },                 // on 9/30/2025, gone by Feb 1 2026
    { expirationDate: "2026-12-31", joinDate: "2025-10-02" },                 // joined after cutoff: out
    { expirationDate: "2024-12-31", joinDate: "2019-01-01" },                 // already gone: out
    { expirationDate: "2026-12-31", joinDate: "2019-01-01", isRole: true }];  // role: out
  var h = R.renewalHistory(ms, "2026-10-19", CFG, 2024), last = h[h.length - 1];
  eq(h.map(function (x) { return x.year; }), [2024, 2025]);
  eq([last.ref, last.base, last.start.length, last.kept.length, last.pct], ["2026-02-01", "2025-09-30", 2, 1, 50]);
});
test("trend points come from saved full imports with renewal rows", function () {
  var c = R.cycleForYear(2026, CFG), snaps = [
    { mode: "full", date: "2026-10-05", renewalRows: [["2026-12-31", "2020-01-01"], ["2027-12-31", "2020-01-01"]] },
    { mode: "full", date: "2026-09-01", renewalRows: [["2026-12-31", "2020-01-01"]] },
    { mode: "full", date: "2026-10-10" }, { mode: "partial", date: "2026-10-11", renewalRows: [["2027-12-31", ""]] }];
  eq(R.renewalSeries(snaps, c, "2026-10-19").map(function (p) { return [p.date, p.pct]; }), [["2026-10-05", 50]]);
});

console.log("Membership directory (src/logic.js)");
test("search matches any field, all terms required", function () {
  eq(L.searchMembers(members, "alex4@example.com").length, 1);
  eq(L.searchMembers(members, "sample1 alex1").length > 0, true);
  assert.ok(L.searchMembers(members, "oak ridge").length > 0);
});
test("sorting puts blanks last in both directions; member numbers sort numerically", function () {
  var ms = [{ memberNumber: "10", lastName: "B" }, { memberNumber: "9", lastName: "A" }, { memberNumber: "", lastName: "C" }];
  eq(L.sortMembers(ms, "memberNumber", "asc").map(function (m) { return m.lastName; }), ["A", "B", "C"]);
  eq(L.sortMembers(ms, "memberNumber", "desc").map(function (m) { return m.lastName; }), ["B", "A", "C"]);
});
test("dates display as M/D/YYYY", function () { eq(L.formatDate("2025-03-09"), "3/9/2025"); });

console.log("Insurance waiver job (sync/waivers-job.js)");
var W = require("../sync/waivers-job.js");
test("counts new waivers and nothing new", function () {
  eq(W.parseWaiverRun({ status: 0, stdout: "3 email(s) in the Inbox.\r\nsaved: a.pdf\r\nsaved: b.pdf\r\n2 new PDF(s). Output folder: X\r\n", stderr: "" }), { ok: true, saved: 2, message: "" });
  eq(W.parseWaiverRun({ status: 0, stdout: "0 new PDF(s). Output folder: X\n", stderr: "" }), { ok: true, saved: 0, message: "" });
});
test("a failed run keeps the count of what was saved and never passes on names", function () {
  var a = W.parseWaiverRun({ status: 1, stdout: "saved: a.pdf\n1 new PDF(s). Output folder: X\n", stderr: "1 OneDrive link(s) could not be downloaded.\n" });
  eq(a, { ok: false, saved: 1, message: "1 OneDrive link(s) could not be downloaded." });
  var b = W.parseWaiverRun({ status: 1, stdout: "saved: a.pdf\n", stderr: "Traceback (most recent call last):\nFileExistsError: 'Jane Doe Waiver.pdf'\n" });
  eq([b.ok, b.saved, /FileExistsError/.test(b.message), /Jane/.test(b.message)], [false, 1, true, false]);
  eq(/Python was not found/.test(W.parseWaiverRun({ error: { code: "ENOENT" } }).message), true);
  eq(/app password file/.test(W.parseWaiverRun({ status: 1, stderr: "Missing the membership mailbox app password file (gmail-membership-app-password.local).\n" }).message), true);
});
test("the waiver job counts forms on file, profiles added and forms waiting, even when all are zero", function () {
  eq(W.manifestCounts({ files: {} }), { forms: 0, profiles: 0, waiting: 0 });
  eq(W.manifestCounts({ files: { a: { upload: [{ verified: true }, { verified: true }] }, b: { upload: [{ verified: false }] }, c: { upload: null } } }), { forms: 3, profiles: 2, waiting: 2 });
  eq(W.manifestCounts(null), null);
  eq(W.emailsFound("0 email(s) in the Inbox with Waiver/Waivers in the subject.\n"), 0);
  eq(W.emailsFound("nothing"), null);
  eq(W.emailsFound("4 email(s) in the scanned folders (Inbox, Junk Mail) with Waiver/Waivers in the subject.\n"), 4);
});
test("the waiver job passes each folder to scan on to the script, and a missing folder is a message safe to show", function () {
  eq(W.emailOutcome("1 email(s) left where they were found.\n").kept, 1);
  eq(/was not found/.test(W.parseWaiverRun({ status: 1, stderr: "The Junk Mail folder to scan was not found in the membership mailbox.\n" }).message), true);
});
test("the waiver job reports each found email's date and what happened to it", function () {
  var o = W.emailOutcome("found: 2026-12-05T09:00:00-05:00\r\nfound: undated\r\n1 email(s) filed in the folder.\r\n0 filed email(s) had no waiver PDF.\r\n1 email(s) left in the Inbox.\r\n");
  eq(o, { emailDates: ["2026-12-05T09:00:00-05:00"], emailList: [], filed: 1, noPdf: 0, kept: 1 });
  eq(W.emailOutcome('email: {"date":"d","from":"A <a@example.test>","subject":"Waiver","messageId":"<x@y>"}\nemail: {cut').emailList, [{ date: "d", from: "A <a@example.test>", subject: "Waiver", messageId: "<x@y>", members: [], body: "", attachments: [], files: [], profiles: {} }]);
  eq(W.emailOutcome("crash"), { emailDates: [], emailList: [], filed: null, noPdf: null, kept: null });
});
test("a membership mailbox problem is reported as itself, with its own fix", function () {
  var m = "Missing the membership mailbox app password file (gmail-membership-app-password.local).";
  eq(W.parseWaiverRun({ status: 1, stdout: "0 new PDF(s). Output folder: X\n", stderr: m + "\n" }).message, m);
  assert.ok(/etccwebsite\.membership/.test(require("../src/logic.js").jobFix(false, m)));
});
test("a failed job run says how to correct it; a good run says nothing", function () {
  var L = require("../src/logic.js");
  eq(L.jobFix(true, "anything"), "");
  assert.ok(/clubexpress-login/.test(L.jobFix(false, "Data import failed: ClubExpress is signed out")));
  assert.ok(/etccwebsite\.membership/.test(L.jobFix(false, "Gmail refused the membership mailbox sign-in. Check its app password file.")));
  assert.ok(L.jobFix(false, "something odd").length > 0);
});
test("every fix in the shared table is a pattern PHP can use too, ending in a catch-all", function () {
  var f = require("../deploy/job-fixes.json");
  f.forEach(function (x) { new RegExp(x[0], "i"); assert.ok(x[0].indexOf("~") === -1 && x[1].length > 10, x[0]); });
  eq(f[f.length - 1][0], ".");
});
test("the PC setup file carries the waiver scripts", function () {
  var build = fs.readFileSync(path.join(__dirname, "..", "build.js"), "utf8");
  ["sync/waivers-job.js", "sync/waivers_download.py", "sync/waivers-onedrive.js"].forEach(function (f) { assert.ok(build.indexOf('"' + f + '"') !== -1, f); });
});

test("waiver forms are matched to a household by file name only when one member fits", function () {
  var A = require("../sync/waivers-auto");
  var roster = [
    { number: "1", first: "Dwayne", last: "Gross", name: "Dwayne Gross", household: "1" },
    { number: "2", first: "Charlene", last: "Gross", name: "Charlene Gross", household: "1" },
    { number: "3", first: "Bob", last: "Kesterson", name: "Bob Kesterson", household: "3" },
    { number: "4", first: "Bill", last: "Kesterson", name: "Bill Kesterson", household: "4" }
  ];
  var g = A.matchForm("2026-12-06 Gross D Waiver 2027.pdf", roster);
  assert.deepStrictEqual(g.members.map(function (m) { return m.number; }), ["1", "2"]);
  assert.ok(A.matchForm("2026-12-05 Kesterson B Waiver 2027.pdf", roster).skip, "two members start with B");
  assert.ok(A.matchForm("2026-12-05 Nobody X Waiver 2027.pdf", roster).skip);
  assert.ok(A.matchForm("scan.pdf", roster).skip);
  assert.strictEqual(A.parseFormName("2026-12-05 Kesterson WB Waiver 2027.pdf").initial, "w");
});

console.log("\n" + passed + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);
