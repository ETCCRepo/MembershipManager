/* app.js — ETCC Membership Manager UI.
 * index.php injects data through window.__membership.ingest*() on every page
 * load; renderViews() rebuilds #app from `state`.
 *
 *   Dashboard  — headline counts and charts
 *   Members    — searchable, sortable, filterable directory
 *   Import     — ClubExpress CSV: local preview, mapping, validation, history
 *
 * All text is inserted with textContent (el() below) — never innerHTML.
 */
(function () {
  "use strict";

  var L = window.MembershipLogic, I = window.MembershipImport, R = window.MembershipReports, C = window.MembershipCharts;
  var SITE = window.__membershipSite || { importUrl: "members-import.php", logoutUrl: "logout.php", csrf: "" };

  // "Show" setting (Members / Households / Both) is site-wide and remembered in this browser.
  function loadView() {
    try { var v = localStorage.getItem("mm.view"); return v === "members" || v === "households" ? v : "both"; } catch (e) { return "both"; }
  }

  var state = {
    tab: "dashboard",
    members: [], importedAt: null, importLog: [], snapshots: [],
    unit: "people", includeRoles: false,
    filters: { status: "Active", type: "", state: "", city: "" }, // lapsed (Expired/Dropped) people are imported too; Members shows Active until changed
    preset: "12m", periodMode: "rolling", custom: { start: "", end: "" },
    report: "new",
    search: "", sortKey: "lastName", sortDir: "asc",
    detailMember: null, list: null, menuOpen: false,
    imp: null, chartPage: null, open: {}, secKeys: [], view: loadView(), settings: { renewalStart: "10-01", renewalEnd: "12-31", autoRenewDate: "10-01", renewalSnapshot: "02-01", renewalYears: {} }, sync: null,
    meetingEnd: null, meetingOpts: { joined: true, summary: true, renewals: true, anniversaries: true },
    dev: { loading: false, unlocked: false, system: null, message: "", error: "" },
    reeder: [],
    nli: null
  };

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (attrs[k] == null) return;
      if (k === "class") e.className = attrs[k];
      else if (k === "text") e.textContent = attrs[k];
      else e.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return e;
  }
  function num(n) { return Number(n).toLocaleString("en-US", { maximumFractionDigits: 1 }); }
  function fmtDateTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleString("en-US", { timeZone: R.TZ, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";
  }
  function today() { return R.todayET(); }
  function unitWord(n) { return state.unit === "households" ? (n === 1 ? "household" : "households") : (n === 1 ? "person" : "people"); }
  // Every count card shows members/households. A household = everyone sharing a primary member number (ClubExpress import).
  // Renewal start/end (month-day) set in the Admin menu and shared by every browser.
  // Per-year renewal start/end overrides (an empty PHP array arrives as []).
  function yearsOf(st) { return st && st.renewalYears && !Array.isArray(st.renewalYears) ? st.renewalYears : {}; }
  function renewalCfg() { return { start: state.settings.renewalStart, end: state.settings.renewalEnd, autoRenew: state.settings.autoRenewDate, snapshot: state.settings.renewalSnapshot, years: state.settings.renewalYears }; }
  function windowText(w, t) {
    return w.open ? "renewal window closes " + L.formatDate(w.end) + " (" + R.daysBetween(t, w.end) + " days)" : "next renewal window opens " + L.formatDate(w.nextStart);
  }
  function viewKinds() { return state.view === "both" ? ["members", "households"] : [state.view]; }
  function kindCount(list, kind) { return kind === "households" ? R.householdTotal(list) : list.length; }
  function viewCounts(list) { return viewKinds().map(function (k) { return kindCount(list, k); }); }
  function viewNames(prefix) {
    return viewKinds().map(function (k) { var w = (prefix || "") + (k === "households" ? "households" : "members"); return w.charAt(0).toUpperCase() + w.slice(1); });
  }
  function viewWord() { return state.view === "both" ? "members/households" : state.view; }
  function viewNoun() { return state.view === "households" ? "households" : "members"; }
  // One number per chart bar: households in Households view, otherwise members.
  function chartVal(list) { return state.view === "households" ? R.householdTotal(list) : list.length; }
  function chartRows(rows) { return rows.map(function (r) { var o = Object.assign({}, r); o.count = chartVal(r.members); return o; }); }
  function distV() { return chartRows(R.distribution.apply(R, arguments)); }
  // Card text: 361/217 (Both), 361 (Members) or 217 (Households).
  function mmhh(list) { return viewCounts(list).map(num).join("/"); }
  function signed(n) { var r = Math.round(n * 10) / 10; return (r > 0 ? "+" : "") + num(r); }
  function mmhhDelta(cur, prev) { return viewKinds().map(function (k) { return signed(kindCount(cur, k) - kindCount(prev, k)); }).join("/"); }
  var vdelta = mmhhDelta;
  function pct(a, b) { return b ? Math.round(a / b * 1000) / 10 + "%" : "—"; }

  // ---------- data ingest (called by index.php's boot script) ----------
  window.__membership = {
    ingestMembers: function (members, importedAt) {
      state.members = Array.isArray(members) ? members : [];
      state.importedAt = importedAt || null;
      renderViews();
    },
    ingestImportLog: function (log) { state.importLog = Array.isArray(log) ? log : []; renderViews(); },
    ingestSnapshots: function (snaps) { state.snapshots = Array.isArray(snaps) ? snaps : []; renderViews(); },
    ingestAccessReport: function (rows) { state.dev.accessReport = Array.isArray(rows) ? rows : []; renderViews(); },
    ingestNotLoggedIn: function (d) { state.nli = d && typeof d === "object" ? d : null; renderViews(); },
    ingestReeder: function (rows) { state.reeder = Array.isArray(rows) ? rows : []; renderViews(); },
    ingestSettings: function (st) { if (st && typeof st === "object") { state.settings = { renewalStart: st.renewalStart || "10-01", renewalEnd: st.renewalEnd || "12-31", autoRenewDate: st.autoRenewDate || "10-01", renewalSnapshot: st.renewalSnapshot || "02-01", renewalYears: yearsOf(st) }; renderViews(); } },
    ingestSync: function (sy) { state.sync = sy && typeof sy === "object" ? sy : null; renderViews(); }
  };

  // ---------- derived data ----------
  function filteredPool() {
    var f = state.filters;
    return R.pool(state.members, {
      includeRoles: state.includeRoles, unit: state.unit,
      status: f.status ? [f.status] : ["Active"], types: f.type ? [f.type] : null,
      states: f.state ? [f.state] : null, cities: f.city ? [f.city] : null
    });
  }
  // People-level records under the current filters, regardless of the Count selector
  // (household figures use the club's formula on people records).
  function peoplePoolFiltered() {
    var f = state.filters;
    return R.pool(state.members, { includeRoles: state.includeRoles, unit: "people",
      status: f.status ? [f.status] : ["Active"], types: f.type ? [f.type] : null, states: f.state ? [f.state] : null, cities: f.city ? [f.city] : null });
  }
  function currentPeriod() { return R.period(state.preset, today(), state.periodMode, state.custom); }
  function distinct(key) {
    var seen = {};
    state.members.forEach(function (m) { seen[m[key] || "(blank)"] = true; });
    return Object.keys(seen).sort();
  }

  // ---------- header hamburger menu ----------
  function buildHeaderMenu() {
    var header = $("header.app");
    if (!header) return;
    var btn = el("button", { class: "hamburger-btn", title: "Menu", "aria-label": "Menu", "aria-expanded": "false" },
      [el("span", { class: "bar" }), el("span", { class: "bar" }), el("span", { class: "bar" })]);
    btn.addEventListener("click", function (e) { e.stopPropagation(); state.menuOpen = !state.menuOpen; renderHeaderMenu(); });
    var hdrLeft = header.querySelector(".hdr-left") || header;
    hdrLeft.insertBefore(btn, hdrLeft.firstChild);
    var backdrop = el("div", { class: "hdr-nav-backdrop" });
    backdrop.addEventListener("click", closeMenu);
    var menu = el("div", { class: "hdr-menu" });
    menu.addEventListener("click", function (e) { e.stopPropagation(); });
    document.body.appendChild(backdrop);
    document.body.appendChild(menu);
    document.addEventListener("click", closeMenu);
    renderHeaderMenu();
  }
  function closeMenu() { if (state.menuOpen) { state.menuOpen = false; renderHeaderMenu(); } }
  function renderHeaderMenu() {
    var btn = $(".hamburger-btn"), menu = $(".hdr-menu"), backdrop = $(".hdr-nav-backdrop");
    if (!menu) return;
    btn.classList.toggle("open", state.menuOpen);
    btn.setAttribute("aria-expanded", state.menuOpen ? "true" : "false");
    menu.classList.toggle("open", state.menuOpen);
    backdrop.classList.toggle("open", state.menuOpen);
    menu.innerHTML = "";
    var dev = el("button", { class: "hdr-menu-item" }, ["🛠 Admin"]);
    dev.addEventListener("click", function () { state.menuOpen = false; renderHeaderMenu(); openDeveloper(); });
    menu.appendChild(dev);
    menu.appendChild(el("a", { class: "hdr-menu-item", href: SITE.logoutUrl }, ["⎋ Logout"]));
  }

  // ---------- shell ----------
  function selectTab(id) {
    state.tab = id;
    state.open = {};
    state.dev.newToken = null;
    try { history.replaceState(null, "", "#" + id); } catch (e) { /* file:// previews */ }
    renderViews();
    window.scrollTo(0, 0);
  }
  function renderViews() {
    var app = $("#app");
    if (!app) return;
    app.innerHTML = "";
    state.secKeys = [];
    app.appendChild(buildTabs());
    var banner = dataBanner();
    if (banner) app.appendChild(banner);
    var view = state.tab === "members" ? buildMembersView() :
      state.tab === "developer" ? buildDeveloperView() : state.tab === "reeder" ? buildReederView() : state.tab === "access" ? buildAccessView() : state.tab === "notloggedin" ? buildNotLoggedInView() : state.tab === "renewals" ? buildRenewalsView() : state.tab === "meeting" ? buildMeetingView() : buildDashboardView();
    if (state.secKeys.length >= 5) view.insertBefore(sectionControls(), view.firstChild);
    app.appendChild(view);
    renderListModal();
    renderDetailModal();
    renderChartPage();
  }
  function buildTabs() {
    var tabs = [["dashboard", "Dashboard"], ["renewals", "Renewals"], ["meeting", "Monthly Meeting"], ["members", "Members"], ["reeder", "Reeder Rewards"], ["access", "Access Control"], ["notloggedin", "Not Logged In"]];
    var bar = el("div", { class: "tabs no-print", role: "tablist" }, tabs.map(function (t) {
      var d = el("div", { class: "tab" + (state.tab === t[0] ? " active" : ""), text: t[1], role: "tab", tabindex: "0" });
      d.addEventListener("click", function () { selectTab(t[0]); });
      d.addEventListener("keydown", function (e) { if (e.key === "Enter") selectTab(t[0]); });
      return d;
    }));
    bar.appendChild(el("span", { class: "spacer" }));
    // The Reeder Rewards and Access Control tabs have their own toolbar buttons and no Members/Households view.
    if (state.tab === "reeder" || state.tab === "access" || state.tab === "notloggedin") return bar;
    // Applies to every page: cards, charts and report tables show members, households, or both.
    var pick = select("Show", [["members", "Members"], ["households", "Households"], ["both", "Both"]], state.view, function (v) {
      state.view = v;
      try { localStorage.setItem("mm.view", v); } catch (e) { /* private mode: setting just isn't remembered */ }
      renderViews();
    });
    var tabPrint = el("button", { class: "btn", type: "button", title: "Print this tab" }, ["🖨 Print"]);
    tabPrint.addEventListener("click", function () { window.print(); });
    bar.appendChild(tabPrint);
    pick.className += " view-pick";
    bar.appendChild(pick);
    return bar;
  }
  function emptyRosterState() {
    var b = el("button", { class: "btn primary" }, ["Import members (Admin menu)"]);
    b.addEventListener("click", function () { openDeveloper(); });
    return el("div", { class: "panel empty-state" }, [el("p", { text: "No membership data has been imported yet." }), b]);
  }

  // ---------- shared controls ----------
  function select(label, options, value, onChange) {
    var s = el("select", { "aria-label": label });
    options.forEach(function (o) {
      var op = el("option", { value: o[0], text: o[1] });
      if (String(o[0]) === String(value)) op.selected = true;
      s.appendChild(op);
    });
    s.addEventListener("change", function () { onChange(s.value); });
    return el("label", { class: "ctl" }, [label + " ", s]);
  }
  function filterBar(withUnit) {
    var f = state.filters;
    function opts(key, all) { return [["", all]].concat(distinct(key).map(function (v) { return [v === "(blank)" ? "(blank)" : v, v]; })); }
    var bar = el("div", { class: "toolbar filters no-print" });
    bar.appendChild(select("Status", opts("status", "All statuses"), f.status, function (v) { f.status = v; renderViews(); }));
    bar.appendChild(select("Type", opts("membershipType", "All types"), f.type, function (v) { f.type = v; renderViews(); }));
    bar.appendChild(select("State", opts("state", "All states"), f.state, function (v) { f.state = v; renderViews(); }));
    bar.appendChild(select("City", opts("city", "All cities"), f.city, function (v) { f.city = v; renderViews(); }));
    var roles = el("input", { type: "checkbox" });
    roles.checked = state.includeRoles;
    roles.addEventListener("change", function () { state.includeRoles = roles.checked; renderViews(); });
    bar.appendChild(el("label", { class: "ctl", title: "Role accounts (officer positions) are not members, so they are left out unless ticked." }, [roles, " Include role accounts"]));
    if (f.status || f.type || f.state || f.city) {
      var clr = el("button", { class: "btn" }, ["Clear filters"]);
      clr.addEventListener("click", function () { state.filters = { status: "", type: "", state: "", city: "" }; renderViews(); });
      bar.appendChild(clr);
    }
    return bar;
  }
  function memberLine(m) { return L.fullName(m) || "(no name)"; }
  function listColumns() {
    return [["Name", memberLine], ["Member #", function (m) { return m.memberNumber; }], ["Type", function (m) { return m.membershipType; }],
      ["Status", function (m) { return m.status; }], ["Joined", function (m) { return m.joinDate ? L.formatDate(m.joinDate) : m.joinDateRaw || ""; }],
      ["Expires", function (m) { return m.expirationDate ? L.formatDate(m.expirationDate) : ""; }],
      ["Renewed", function (m) { return m.lastRenewalDate ? L.formatDate(m.lastRenewalDate) : ""; }], ["City", function (m) { return m.city; }]];
  }

  // Click-through: the members behind a number or a chart segment.
  function openList(title, members, note) {
    // New-member lists read oldest join date first (then by name); other lists keep the order they were given.
    if (/^New members/.test(title)) members = members.slice().sort(function (x, y) { return (x.joinDate || "") < (y.joinDate || "") ? -1 : (x.joinDate || "") > (y.joinDate || "") ? 1 : memberLine(x).localeCompare(memberLine(y)); });
    state.list = { title: title, members: members, note: note || "" };
    renderListModal();
  }
  function download(name, text) {
    var blob = new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" });
    var a = el("a", { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function memberRows(members) {
    var cols = L.MEMBER_COLUMNS;
    return { header: cols.map(function (c) { return c.label; }), rows: members.map(function (m) { return cols.map(function (c) { return L.displayValue(m, c); }); }) };
  }
  function renderListModal() {
    var host = $("#listHost");
    if (!host) return;
    host.innerHTML = "";
    var st = state.list;
    if (!st) return;
    function close() { state.list = null; renderListModal(); }
    var cols = listColumns();
    var thead = el("thead", {}, [el("tr", {}, cols.map(function (c) { return el("th", { text: c[0] }); }))]);
    var tbody = el("tbody");
    st.members.forEach(function (m) {
      var tr = el("tr", {}, cols.map(function (c) { return el("td", { text: c[1](m) || "" }); }));
      tr.addEventListener("click", function () { state.detailMember = m; renderDetailModal(); });
      tbody.appendChild(tr);
    });
    var closeBtn = el("button", { class: "btn" }, ["✕ Close"]);
    closeBtn.addEventListener("click", close);
    // Print just this list: body.print-modal hides the page behind it (see styles.css) while the dialog prints.
    var prn = el("button", { class: "btn" }, ["🖨 Print"]);
    prn.addEventListener("click", printModal);
    var exp = el("button", { class: "btn" }, ["⬇ Export"]);
    exp.addEventListener("click", function () { var t = memberRows(st.members); download("members.csv", I.toCsv(t.header, t.rows)); });
    var body = [el("div", { class: "count", text: num(st.members.length) + " record" + (st.members.length === 1 ? "" : "s") + (st.note ? " · " + st.note : "") })];
    body.push(st.members.length ? el("div", { class: "tablewrap modal-table" }, [tkEnhanceTable(el("table", { class: "grid" }, [thead, tbody]), st.tkKey || (st.tkKey = "list#" + (++tkSeq)))]) : el("div", { class: "empty-state", text: "No members." }));
    var modal = el("div", { class: "modal wide", role: "dialog", "aria-modal": "true", "aria-label": st.title }, [
      el("div", { class: "modal-head" }, [el("h3", { text: st.title }), prn, exp, closeBtn]),
      el("div", { class: "modal-body" }, body)
    ]);
    var backdrop = el("div", { class: "modal-backdrop no-print" }, [modal]);
    backdrop.addEventListener("click", function (e) { if (e.target === backdrop) close(); });
    host.appendChild(backdrop);
  }

  // Print just the open dialog: body.print-modal hides the page behind it (see styles.css) while it prints.
  function printModal() {
    document.body.classList.add("print-modal");
    var done = function () { document.body.classList.remove("print-modal"); window.removeEventListener("afterprint", done); };
    window.addEventListener("afterprint", done);
    window.print();
  }

  function renderDetailModal() {
    var host = $("#detailHost");
    if (!host) return;
    host.innerHTML = "";
    var m = state.detailMember;
    if (!m) return;
    function close() { state.detailMember = null; renderDetailModal(); }
    var known = el("div", { class: "detail-grid" });
    L.MEMBER_COLUMNS.forEach(function (c) {
      var v = L.displayValue(m, c);
      if (!v) return;
      known.appendChild(el("div", { class: "k", text: c.label }));
      known.appendChild(el("div", { class: "v", text: v }));
    });
    var sections = [el("div", { class: "modal-section" }, [el("h4", { text: "Membership" }), known])];
    if ((m.flags || []).length) {
      sections.push(el("div", { class: "modal-section" }, [el("h4", { text: "Data notes" }), el("div", { class: "hint", text: m.flags.map(flagText).join(" · ") })]));
    }
    var fields = m.fields || {};
    var keys = Object.keys(fields).filter(function (k) { return String(fields[k]).trim() !== ""; });
    if (keys.length) {
      var all = el("div", { class: "detail-grid" });
      keys.forEach(function (k) { all.appendChild(el("div", { class: "k", text: k })); all.appendChild(el("div", { class: "v", text: fields[k] })); });
      sections.push(el("div", { class: "modal-section" }, [el("h4", { text: "All columns from the import" }), all]));
    }
    var closeBtn = el("button", { class: "btn" }, ["✕ Close"]);
    closeBtn.addEventListener("click", close);
    var prn = el("button", { class: "btn" }, ["🖨 Print"]);
    prn.addEventListener("click", printModal);
    var exp = el("button", { class: "btn" }, ["⬇ Export"]);
    exp.addEventListener("click", function () { var t = memberRows([m]); download("member-" + (m.memberNumber || "record") + ".csv", I.toCsv(t.header, t.rows)); });
    var modal = el("div", { class: "modal", role: "dialog", "aria-modal": "true" }, [
      el("div", { class: "modal-head" }, [el("h3", { text: L.fullName(m) || "Member" }), prn, exp, closeBtn]),
      el("div", { class: "modal-body" }, sections)
    ]);
    var backdrop = el("div", { class: "modal-backdrop no-print top", }, [modal]);
    backdrop.addEventListener("click", function (e) { if (e.target === backdrop) close(); });
    host.appendChild(backdrop);
  }
  function flagText(f) {
    if (f.indexOf("badDate:") === 0) return "unreadable " + f.slice(8);
    return { sharedMemberNumber: "member number shared with another person", noMemberNumber: "no member number in export", zipPadded: "ZIP leading zero restored", expiresBeforeJoin: "expires before join date" }[f] || f;
  }

  // ---------- plain-language banner of data caveats ----------
  function caveats(pool) {
    var suspect = R.suspectJoinDates(state.members), items = [];
    Object.keys(suspect).forEach(function (d) {
      items.push(num(suspect[d]) + " members share the join date " + L.formatDate(d) + ". That looks like a ClubExpress data-load date rather than a real join day, so these members are left out of new-member counts and tenure.");
    });
    items.unshift("Cards and charts show members/households (a household = everyone sharing a primary member number, so singles and couples); the Show menu switches to just one. The dashboard always covers the whole club; filter by status, type or place on the Members tab. Times are " + R.TZ + "; today is " + L.formatDate(today()) + ".");
    var roles = state.members.filter(R.isRole).length;
    if (roles && !state.includeRoles) items.push(num(roles) + " role accounts (officer positions) are not counted as members.");
    items.push("This is a current roster. Members who left before the latest export are not in it, so totals over time come only from dated imports saved here (see the Total membership over time chart).");
    var box = el("details", { class: "panel notes" }, [el("summary", { text: "About these numbers" })]);
    box.appendChild(el("ul", {}, items.map(function (t) { return el("li", { text: t }); })));
    return box;
  }

  // ---------- Collapsible sections ----------
  // Pages open with their sections collapsed (the dashboard opens expanded). A section's open/closed state lives in state.open[key]
  // (so it survives re-renders on the same page) and is cleared when you move to another page or report.
  function makeCollapsible(panel, key, opts) {
    opts = opts || {};
    var h = panel.querySelector(":scope > h3");
    if (!h) return panel;
    var kids = Array.prototype.slice.call(panel.childNodes).filter(function (n) { return n !== h; });
    panel.appendChild(el("div", { class: "sec-body" }, kids));
    var btn = el("button", { type: "button", class: "sec-toggle no-print" });
    h.insertBefore(btn, h.firstChild);
    panel.classList.add("collapsible");
    state.secKeys.push(key);
    var name = h.textContent.replace(/[▸▾]/g, "").replace(/⤢ full page/, "").trim();
    // Default state: collapsed everywhere except the dashboard, which opens expanded. An explicit
    // true/false in state.open (from a click, Expand all or Collapse all) overrides the default.
    function isOpen() { return state.open[key] !== undefined ? state.open[key] : key.indexOf("dash:") === 0; }
    function sync() {
      var open = isOpen();
      panel.classList.toggle("collapsed", !open);
      btn.textContent = open ? "▾" : "▸";
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      btn.setAttribute("aria-label", (open ? "Collapse " : "Expand ") + name);
    }
    function toggle(e) {
      if (e) e.stopPropagation();
      state.open[key] = !isOpen();
      sync();
    }
    btn.addEventListener("click", toggle);
    if (opts.headClick !== false) h.addEventListener("click", toggle);
    sync();
    return panel;
  }
  function sectionControls() {
    var all = el("button", { class: "btn" }, ["▾ Expand all"]), none = el("button", { class: "btn" }, ["▸ Collapse all"]);
    all.addEventListener("click", function () { state.secKeys.forEach(function (k) { state.open[k] = true; }); renderViews(); });
    none.addEventListener("click", function () { state.secKeys.forEach(function (k) { state.open[k] = false; }); renderViews(); });
    return el("div", { class: "sec-controls no-print" }, [all, none]);
  }

  // ---------- Dashboard ----------
  function kpi(label, value, sub, onClick) {
    var d = el("div", { class: "kpi" + (onClick ? " click" : ""), tabindex: onClick ? "0" : null, role: onClick ? "button" : null }, [
      el("div", { class: "kpi-label", text: label }), el("div", { class: "kpi-value", text: String(value) }), el("div", { class: "kpi-sub", text: sub || "" })
    ]);
    if (onClick) {
      d.addEventListener("click", onClick);
      d.addEventListener("keydown", function (e) { if (e.key === "Enter") onClick(); });
    }
    return d;
  }
  function chartPanel(title, node, help, onOpen) {
    var card = el("div", { class: "panel chart-panel" + (onOpen ? " openable" : ""), title: onOpen ? "Click for the full-page view" : null, tabindex: onOpen ? "0" : null }, [
      el("h3", {}, [title, onOpen ? el("span", { class: "open-hint no-print", text: "⤢ full page" }) : null]), help ? el("div", { class: "hint", text: help }) : null, node]);
    if (onOpen) {
      // Clicking a bar still lists its members; clicking anywhere else on the card opens the full page.
      card.addEventListener("click", function (e) { if (e.target.closest && e.target.closest('[role="button"]')) return; onOpen(); });
      card.addEventListener("keydown", function (e) { if (e.target === card && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onOpen(); } });
    }
    return makeCollapsible(card, "dash:" + title, { headClick: !onOpen });
  }

  // Daily-sync status for the dashboard: nothing until a sync token exists; a red notice when the last run
  // failed or no run has succeeded in 36 hours.
  function syncLine() {
    var sy = state.sync;
    if (!sy || !sy.tokenSet) return null;
    var last = sy.lastSuccessAt ? new Date(sy.lastSuccessAt).getTime() : 0, stale = !last || Date.now() - last > 36 * 3600 * 1000;
    if (sy.ok === false || stale) {
      return { bad: true, text: (sy.ok === false && sy.message ? sy.message : "The automatic data import has not run successfully in over a day") + (last ? " · last success " + fmtDateTime(sy.lastSuccessAt) : " · it has not succeeded yet") };
    }
    return { bad: false, text: "last checked " + fmtDateTime(sy.lastSuccessAt) };
  }

  function importInfo() {
    if (!state.importedAt) return "";
    var src = state.importLog.length && state.importLog[0].sourceFile ? " · " + state.importLog[0].sourceFile : "", sy = syncLine();
    return "Data last changed " + fmtDateTime(state.importedAt) + src + (sy && !sy.bad ? " · " + sy.text : "");
  }

  // "New members / households by month" (last 12 months): shown on the Dashboard and the Members tab.
  function appendNewByMonthCharts(charts, pool, suspect, lineMembers, height, lineHouseholds) {
    var p12 = R.period("12m", today(), "rolling"), vH = state.view === "households", noun = viewNoun();
    var months = vH ? R.householdsMonthly(pool, p12.start, p12.end, suspect) : chartRows(R.monthlyNew(pool, p12.start, p12.end, suspect));
    // Name any bulk-load dates inside the 12 months, so an empty month is not read as "nobody joined".
    var bulkDates = Object.keys(suspect).filter(function (d) { return d >= p12.start && d <= p12.end; }).sort().map(function (d) { return L.formatDate(d); });
    var bulkNote = bulkDates.length ? " Left out as bulk-load dates: " + bulkDates.join(", ") + "." : "";
    charts.appendChild(chartPanel("New " + noun + " by month (last 12 months)", ((vH ? lineHouseholds : lineMembers) ? C.line : C.bar)(months, {
      height: height,
      ariaLabel: "New " + noun + " by month", onSelect: function (d) { openList("New members — " + d.label, d.members); }
    }), (vH ? "A household is everyone who shares a primary member number." : "Click a " + (lineMembers ? "point" : "bar") + " to see who joined.") + bulkNote, function () { openChartPage(vH ? "hnew" : "new"); }));
    if (state.view === "both") charts.appendChild(chartPanel("New households by month (last 12 months)", (lineHouseholds ? C.line : C.bar)(R.householdsMonthly(pool, p12.start, p12.end, suspect), { ariaLabel: "New households by month", onSelect: function (d) { openList("New members — " + d.label, d.members); } }),
      "A household is everyone who shares a primary member number.", function () { openChartPage("hnew"); }));
  }

  // "Membership and growth" cards: all three on the Members tab; the Dashboard shows only Membership (totalOnly). "Month" is the club's meeting month
  // (Wednesday after the first Tuesday through the next first Tuesday), the same one the Monthly Meeting tab uses.
  function appendGrowthCards(growth, pool, suspect, totalOnly) {
    var t = today(), active = pool.filter(R.isActive);
    var mp = R.meetingPeriods(t, 2), mLast = mp.filter(function (x) { return x.completed; })[0], mNow = mp.filter(function (x) { return x.inProgress; })[0];
    function newBetween(a, b) { return R.newMembers(pool, a, b, suspect).members; }
    function newIn(key) { var p = R.period(key, t, "rolling"); return newBetween(p.start, p.end); }
    var last = newBetween(mLast.start, mLast.end), nNow = mNow.start <= t ? newBetween(mNow.start, t) : [];
    growth.appendChild(kpi("Membership", mmhh(active), "today", function () { openList("Membership (active members)", active); }));
    if (totalOnly) return;
    growth.appendChild(kpi("New this month so far", mmhh(nNow), mNow.start <= t ? L.formatDate(mNow.start) + " to today · meeting " + L.formatDate(mNow.end) : "month begins " + L.formatDate(mNow.start), function () { openList("New members — this month so far", nNow, mNow.start <= t ? L.formatDate(mNow.start) + " to today" : ""); }));
    growth.appendChild(kpi("New last month", mmhh(last), mLast.label + " · 3 months " + mmhh(newIn("3m")) + " · year " + mmhh(newIn("12m")), function () { openList("New members — last month", last, mLast.label); }));
  }

  // The overview charts on the Members tab: new by month, households by type, total over time (each opens a full page).
  function appendOverviewCharts(charts, pool, suspect) {
    var active = pool.filter(R.isActive), vH = state.view === "households", vM = state.view === "members";
    appendNewByMonthCharts(charts, pool, suspect, true, undefined, true);
    if (!vM) charts.appendChild(chartPanel("Households by membership type", C.bar(R.householdsByType(active), { ariaLabel: "Households by membership type", onSelect: function (d) { openList("Households: " + d.label, d.members); } }),
      "A household is everyone who shares a primary member number.", function () { openChartPage("htype"); }));
    charts.appendChild(chartPanel(vH ? "Total households over time" : "Total membership over time", totalsNode(totalsData("12m", active), state.view, 260),
      "Today's " + viewNoun() + " by recorded join date. Click for all periods.", function () { openChartPage("tot"); }));
  }

  // One prominent line, under the tabs on every page: when the member data was last updated (the import that last changed
  // the roster), the file it came from, and when the daily import last checked for a newer one.
  function dataBanner() {
    if (!state.importedAt || state.tab === "developer") return null;
    var kids = [el("span", { class: "db-label", text: "Data updated on" }), el("strong", { class: "db-date", text: fmtDateTime(state.importedAt) })];
    return el("div", { class: "data-banner", role: "status" }, kids);
  }

  function buildDashboardView() {
    var view = el("div", { class: "view" });
    if (!state.members.length) { view.appendChild(emptyRosterState()); return view; }
    // The dashboard is the whole-club overview: it ignores the Members filters (roles excluded).
    var t = today(), pool = R.pool(state.members, { status: ["Active"] }), suspect = R.suspectJoinDates(state.members);
    var active = pool.filter(R.isActive);
    var sy = syncLine();
    if (sy && sy.bad) view.appendChild(el("div", { class: "errors", text: sy.text }));

    // Five cards: where we are, what's new, and the renewal picture.
    var rs = R.renewalStatus(pool, t, renewalCfg());
    // Renewed / Left to renew are for this year's renewal (same pool and dates as the Renewals tab).
    var rcfg = renewalCfg(), rw = R.renewalWindow(t, rcfg), rc = R.cycleForYear(rw.open ? +rw.start.slice(0, 4) : +t.slice(0, 4), rcfg);
    var rr = R.renewalRate(pool, rc, t), tgt = L.formatDate(rc.target);
    // New members who joined after the auto-renewal date are renewed automatically, so they count as renewed.
    var autoNew = pool.filter(function (m) { return m.joinDate && m.joinDate > rc.cutoff && m.joinDate <= t; });
    var renewedAll = rr.renewed.concat(autoNew.filter(function (m) { return rr.renewed.indexOf(m) === -1; }))
      .sort(function (x, y) { return (x.joinDate || "") < (y.joinDate || "") ? -1 : (x.joinDate || "") > (y.joinDate || "") ? 1 : memberLine(x).localeCompare(memberLine(y)); });
    var growth = el("div", { class: "kpi-grid" }), grid = el("div", { class: "kpi-grid" });
    appendGrowthCards(growth, pool, suspect, true);
    grid.appendChild(kpi("Renewed", mmhh(renewedAll), "expire " + tgt + " or later · includes " + mmhh(autoNew) + " new since " + L.formatDate(rc.cutoff), function () { openList("Renewed — expire " + tgt + " or later, or joined after " + L.formatDate(rc.cutoff), renewedAll); }));
    grid.appendChild(kpi("Left to renew", mmhh(rr.left), windowText(rw, t), function () { openList("Left to renew — expire before " + tgt, rr.left); }));
    grid.appendChild(kpi("Expired", mmhh(rs.expired), "past expiration date", function () { openList("Expired — expiration date before today", rs.expired); }));
    // Copy of the Renewals tab's "Renewed during the renewal period" card (same pool, figures and click-through).
    var rrAll = R.renewalRate(state.members, rc, t);
    var during = renewalTiming(rrAll.pool, function (m) { return m.lastRenewalDate; }, function (m) { return m.expirationDate; }, rc).during
      .sort(function (x, y) { return (x.lastName || "").localeCompare(y.lastName || "", undefined, { sensitivity: "base" }) || (x.firstName || "").localeCompare(y.firstName || "", undefined, { sensitivity: "base" }); });
    var renewals = el("div", { class: "kpi-grid", style: "display:flex;flex-wrap:wrap" });
    var duringCard = oneLineCard(kpi("Renewed during the renewal period", mmhh(during), "on time · % of members/households in the renewal pool", function () { openList("Renewed during the renewal period", during); }),
      pct(during.length, rrAll.pool.length) + "/" + pct(R.householdTotal(during), R.householdTotal(rrAll.pool)));
    duringCard.style.flex = "0 0 auto";
    renewals.appendChild(duringCard);
    // Copy of the Renewals tab's "% of members renewed" chart, under the card.
    var r1 = function (x) { return Math.round(x * 10) / 10; };
    var pts = R.renewalSeries(state.snapshots, rc, t).map(function (p) { return { date: p.date, count: r1(p.pct), tip: L.formatDate(p.date) + ": " + r1(p.pct) + "% (" + p.renewed + " of " + p.pool + ")" }; });
    if (rrAll.pct !== null && t >= rc.start) pts = pts.filter(function (p) { return p.date !== t; }).concat([{ date: t, count: r1(rrAll.pct), tip: L.formatDate(t) + " (today): " + r1(rrAll.pct) + "% (" + rrAll.renewed.length + " of " + rrAll.pool.length + ")" }]);
    var renewalCol = el("div", {}, [renewals, chartPanel("% of members renewed, " + L.formatDate(rc.start) + " to " + L.formatDate(rc.end),
      C.timeLine([{ name: "% renewed", points: pts }], { start: rc.start, end: rc.end > t ? rc.end : t, emptyText: t < rc.start ? "Renewals open " + L.formatDate(rc.start) + "; the line starts then." : undefined, ariaLabel: "Percent of members renewed over time" }),
      "One point per saved import this cycle, plus today. The trend fills in as daily imports are saved; earlier days were not recorded.")]);
    // A copy of the new-by-month chart (the first of the pair) under the Membership card.
    var underCount = el("div");
    appendNewByMonthCharts(underCount, pool, suspect, true, 300); // same height as the "% of members renewed" chart beside it
    var growthCol = el("div", {}, [growth, underCount.firstChild]);
    if (state.view === "both") view.appendChild(el("div", { class: "hint kpi-key", text: "Figures are members / households." }));
    view.appendChild(el("div", { class: "kpi-groups" }, [["Membership and growth", growthCol], ["Renewals", renewalCol]].map(function (g) {
      return el("div", {}, [el("h3", { class: "kpi-group", text: g[0] }), g[1]]);
    })));

    view.appendChild(caveats(pool));
    return view;
  }

  // ---------- Renewals tab ----------
  // Renewal timing for a list of people, from each one's last renewal date and expiration date. The renewal that set an
  // expiry in year Y belongs to the renewal period that ended in year Y-1 (Admin -> Renewal dates, per-year dates included):
  // before that period started = early, inside it = on time, in the month after it ended = late, two or more months after
  // it ended = after expiring. People without both dates are "no renewal on record". Returns lists, not counts.
  // onlyCycle (optional): count only renewals for that cycle (expiry in its target year); others are left out entirely.
  function renewalTiming(list, lrOf, exOf, onlyCycle) {
    function pd(v) {
      var t = String(v || "").trim(), m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
      if (m) return { y: +m[1], m: +m[2], d: +m[3] };
      m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t);
      return m ? { y: +m[3], m: +m[1], d: +m[2] } : null;
    }
    function iso(p) { return p.y + "-" + ("0" + p.m).slice(-2) + "-" + ("0" + p.d).slice(-2); }
    var cfg = renewalCfg(), out = { early: [], during: [], late: [], expired: [], unknown: [] };
    list.forEach(function (x) {
      var lr = pd(lrOf(x)), ex = pd(exOf(x));
      if (!lr || !ex) { out.unknown.push(x); return; }
      if (onlyCycle && ex.y !== +onlyCycle.target.slice(0, 4)) return;
      // The renewal period (from Admin -> Renewal dates, including any per-year dates) that ended the year before expiry.
      var c = R.cycleForYear(ex.y - 1, cfg);
      if (+c.end.slice(0, 4) !== ex.y - 1) c = R.cycleForYear(ex.y - 2, cfg);
      var k = iso(lr), ey = +c.end.slice(0, 4), em = +c.end.slice(5, 7);
      var lateEnd = em === 12 ? (ey + 1) + "-01-31" : ey + "-" + ("0" + (em + 1)).slice(-2) + "-31";
      if (k < c.start) out.early.push(x);
      else if (k <= c.end) out.during.push(x);
      else if (k <= lateEnd) out.late.push(x);
      else out.expired.push(x);
    });
    return out;
  }

  // Renewals cards: count (and optional percentages) on one line in the card's big font; the label and note wrap inside
  // the card. Used in a flex row so each card is at least as wide as its number line and the cards share the rest.
  function oneLineCard(card, extra) {
    var v = card.querySelector(".kpi-value");
    if (extra) v.appendChild(el("span", { text: " " + extra, style: "margin-left:.4em" }));
    v.style.whiteSpace = "nowrap"; v.style.overflowWrap = "normal";
    [".kpi-label", ".kpi-sub"].forEach(function (sel) { var e = card.querySelector(sel); if (e) { e.style.width = "0"; e.style.minWidth = "100%"; } });
    card.style.flex = "1 1 0"; card.style.minWidth = "max-content";
    return card;
  }

  function buildRenewalsView() {
    var view = el("div", { class: "view" });
    if (!state.members.length) { view.appendChild(emptyRosterState()); return view; }
    var t = today(), cfg = renewalCfg(), w = R.renewalWindow(t, cfg), c = R.cycleForYear(w.open ? +w.start.slice(0, 4) : +t.slice(0, 4), cfg); // this calendar year's renewal, even before it opens
    function byName(list) { return list.slice().sort(function (x, y) { return (x.lastName || "").localeCompare(y.lastName || "", undefined, { sensitivity: "base" }) || (x.firstName || "").localeCompare(y.firstName || "", undefined, { sensitivity: "base" }); }); }
    var rate = R.renewalRate(state.members, c, t); rate.renewed = byName(rate.renewed); rate.left = byName(rate.left); rate.pool = byName(rate.pool);
    var pctText = rate.pct === null ? "n/a" : (Math.round(rate.pct * 10) / 10) + "%";
    var grid = el("div", { class: "kpi-grid", style: "display:flex;flex-wrap:wrap" });
    grid.appendChild(kpi("Renewal start", L.formatDate(c.start), t < c.start ? "opens in " + R.daysBetween(t, c.start) + " days" : t <= c.end ? "window open now" : "window closed"));
    grid.appendChild(kpi("Renewal end", L.formatDate(c.end), "memberships expire this day"));
    // Active members who joined after the cutoff: renewed automatically, so outside the renewal pool.
    var autoRenewed = byName(R.pool(state.members, { status: ["Active"] }).filter(function (m) { return (m.joinDate || "") > c.cutoff; }));
    grid.appendChild(kpi("New member auto renewal start date", L.formatDate(c.cutoff), "joined after this date: renewed automatically (" + mmhh(autoRenewed) + ")", function () { openList("New member auto renewal — joined after " + L.formatDate(c.cutoff), autoRenewed); }));
    grid.appendChild(kpi("Renewal start count", mmhh(rate.pool), "members in the renewal pool", function () { openList("Renewal start count — members in the renewal pool", rate.pool); }));
    grid.appendChild(kpi("Left to renew", mmhh(rate.left), "in the renewal pool · % of members/households in the renewal pool", function () { openList("Left to renew — expire before " + L.formatDate(c.target), rate.left); }));
    [].forEach.call(grid.children, function (card, i) {
      oneLineCard(card, i === grid.children.length - 1 ? pct(rate.left.length, rate.pool.length) + "/" + pct(R.householdTotal(rate.left), R.householdTotal(rate.pool)) : "");
    });
    view.appendChild(grid);
    // When active members last renewed, relative to the renewal period (from the roster's last renewal date).
    // Counted within the renewal pool (as the Renewed list and chart are), so new members who joined after the auto-renewal
    // date are not counted as renewals here (they have their own card).
    var tm = renewalTiming(rate.pool, function (m) { return m.lastRenewalDate; }, function (m) { return m.expirationDate; }, c);
    // One row: a flex line where each card is at least as wide as its number line and the cards share the rest.
    var tgrid = el("div", { class: "kpi-grid", style: "display:flex;flex-wrap:wrap" });
    // Never renewed: members in this year's renewal pool with no last renewal date at all.
    var neverRenewed = rate.pool.filter(function (m) { return !String(m.lastRenewalDate || "").trim(); });
    function poolPct(list) { return pct(list.length, rate.pool.length) + "/" + pct(R.householdTotal(list), R.householdTotal(rate.pool)); }
    [["New member auto renewal", autoRenewed, "joined after " + L.formatDate(c.cutoff) + ": renewed automatically"],
     ["Renewed during the renewal period", tm.during, "on time · % of members/households in the renewal pool", poolPct(tm.during)],
     ["Renewed late", tm.late, "the month after the renewal period · % of members/households in the renewal pool", poolPct(tm.late)],
     ["Renewed after expiring", tm.expired, "two or more months after the renewal period · % of members/households in the renewal pool", poolPct(tm.expired)]].forEach(function (c) {
      var card = kpi(c[0], mmhh(c[1]), c[2], function () { openList(c[0], byName(c[1])); });
      oneLineCard(card, c[3]);
      tgrid.appendChild(card);
    });
    view.appendChild(el("h3", { class: "kpi-group", text: "This renewal year: renewals that run to " + L.formatDate(c.target) }));
    view.appendChild(tgrid);
    function listLink(text, title, list, primary) {
      var a = el("button", { type: "button", class: "btn" + (primary ? " primary" : ""), style: "font-size:1.05rem;padding:.7rem 1.3rem;font-weight:600", text: text + " (" + mmhh(list) + ")" });
      a.addEventListener("click", function () { openList(title, list); });
      return a;
    }
    // (The "List of members who have renewed / not renewed" buttons were removed at the owner's request; the cards open those lists.)
    view.appendChild(el("div", { class: "hint", text: "Percent of members (people). The pool is everyone paid through " + L.formatDate(c.end) + " who joined on or before " + L.formatDate(c.cutoff) + "; role accounts and lifetime dates are left out. The dates are set in the menu → Admin → Renewal dates." }));

    var r1 = function (x) { return Math.round(x * 10) / 10; };
    var pts = R.renewalSeries(state.snapshots, c, t).map(function (p) { return { date: p.date, count: r1(p.pct), tip: L.formatDate(p.date) + ": " + r1(p.pct) + "% (" + p.renewed + " of " + p.pool + ")" }; });
    if (rate.pct !== null && t >= c.start) pts = pts.filter(function (p) { return p.date !== t; }).concat([{ date: t, count: r1(rate.pct), tip: L.formatDate(t) + " (today): " + pctText + " (" + rate.renewed.length + " of " + rate.pool.length + ")" }]);
    var charts = el("div", { class: "chart-grid" });
    charts.appendChild(chartPanel("% of members renewed, " + L.formatDate(c.start) + " to " + L.formatDate(c.end),
      C.timeLine([{ name: "% renewed", points: pts }], { start: c.start, end: c.end > t ? c.end : t, emptyText: t < c.start ? "Renewals open " + L.formatDate(c.start) + "; the line starts then." : undefined, ariaLabel: "Percent of members renewed over time" }),
      "One point per saved import this cycle, plus today. The trend fills in as daily imports are saved; earlier days were not recorded."));
    var hist = R.renewalHistory(state.members, t, cfg, 2024).filter(function (h) { return h.pct !== null; });
    hist.forEach(function (h) { h.start = byName(h.start); h.kept = byName(h.kept); });
    var sd = L.formatDate("2001-" + cfg.snapshot).replace(/\/2001$/, "");
    function pctOf(h, kind) { var a = kindCount(h.start, kind); return a ? kindCount(h.kept, kind) / a * 100 : 0; }
    var bars = hist.map(function (h) { return { label: String(h.year), count: r1(pctOf(h, state.view === "households" ? "households" : "members")), members: h.kept }; });
    charts.appendChild(chartPanel("Renewed %, Since Club Express Migration", C.bar(bars, {
      ariaLabel: "Members on the snapshot date as a percent of members on December 31, by year", emptyText: "No snapshot dates have passed yet.",
      onSelect: function (d) { var h = hist.filter(function (x) { return String(x.year) === d.label; })[0]; openList("Members on " + L.formatDate(h.ref) + " — " + d.count + "% (" + h.start.length + " on " + L.formatDate(h.base) + " ÷ " + h.kept.length + " on " + L.formatDate(h.ref) + ")", h.kept); }
    }), "Each bar: (members after renewal ÷ members before renewal) × 100; members are counted the day before the renewal period starts and on " + sd + " the following year, leaving out people who joined after that year's new member auto renewal date. Bars are labeled by the year the renewal period starts. Years are skipped when ClubExpress no longer lists anyone who lapsed in them."));
    // Each count opens the member names behind it: the day before renewals start, the snapshot date, and who is in the first but not the second.
    function nameLink(list, title, date) {
      var a = el("a", { href: "#", text: mmhh(list) });
      a.addEventListener("click", function (e) { e.preventDefault(); openList(title, list); });
      return el("td", {}, [a, el("div", { class: "hint", text: date })]);
    }
    var rows = hist.map(function (h) {
      var inKept = {}; h.kept.forEach(function (m) { inKept[m.key] = true; });
      var gone = h.start.filter(function (m) { return !inKept[m.key]; });
      return el("tr", {}, [el("td", { text: String(h.year) }), nameLink(h.start, "Members on " + L.formatDate(h.base), "on " + L.formatDate(h.base)), nameLink(h.kept, "Members on " + L.formatDate(h.ref), "on " + L.formatDate(h.ref)),
        nameLink(gone, "On " + L.formatDate(h.base) + " but not on " + L.formatDate(h.ref), L.formatDate(h.base) + " to " + L.formatDate(h.ref)), el("td", { text: h.pct === null ? "n/a" : viewKinds().map(function (k) { return r1(pctOf(h, k)) + "%"; }).join("/") })]);
    });
    charts.appendChild(el("div", { class: "panel", style: "grid-column:1 / -1" }, [el("h3", { text: "Supporting table" }), el("div", { class: "tablewrap" }, [el("table", { class: "grid static" }, [
      el("thead", {}, [el("tr", {}, ["Renewal year", "Before Renewal", "After Renewal", "Lost", "Renewed %"].map(function (x) { return el("th", { text: x }); }))]), el("tbody", {}, rows)])])]));
    view.appendChild(charts);
    return view;
  }

  function snapshotChart() {
    var series = R.snapshotSeries(state.snapshots).map(function (s) { return { label: s.date, count: state.view === "households" ? s.households : s.count, members: [] }; });
    if (series.length < 2) {
      return el("div", { class: "chart-empty" }, [series.length === 1 ?
        "Only one full import is saved so far (" + series[0].label + ": " + num(series[0].count) + " " + viewNoun() + "). A trend line appears after the next full import." :
        "No full import has been saved yet."]);
    }
    return C.line(series, { ariaLabel: "Active members over time" });
  }

  // ---------- Sections (tables with a supporting chart/table, used by Monthly Meeting) ----------
  function renderSection(s, key) {
    var panel = el("div", { class: "panel chart-panel" }, [el("h3", { text: s.title })]);
    if (s.chart) panel.appendChild(s.chart());
    var thead = el("thead", {}, [el("tr", {}, s.header.map(function (h) { return el("th", { text: h }); }))]);
    var tbody = el("tbody");
    s.rows.forEach(function (r, i) {
      var tr = el("tr", {}, r.map(function (c, ci) { return el("td", { text: String(c), class: typeof c === "number" ? "num" : "" }); }));
      var list = s.members && s.members[i];
      if (String(r[0]) === "Total") tr.className = "cc-total"; // stays at the bottom and is re-summed under filters
      if (list && list.length) {
        tr.className = (tr.className ? tr.className + " " : "") + "click";
        tr.setAttribute("title", "Click to list these members");
        tr.addEventListener("click", function () { if (s.detail) { state.detailMember = list[0]; renderDetailModal(); } else openList(s.title + " — " + r[0], list); });
      }
      tbody.appendChild(tr);
    });
    if (!s.rows.length) tbody.appendChild(el("tr", {}, [el("td", { colspan: String(s.header.length), class: "empty-state", text: "Nothing to show for this selection." })]));
    var det = el("details", { class: "support", open: "open" }, [el("summary", { text: "Supporting table" }), el("div", { class: "tablewrap" }, [tkEnhanceTable(el("table", { class: "grid static" }, [thead, tbody]), "section:" + key)])]);
    panel.appendChild(det);
    if (s.note) panel.appendChild(el("div", { class: "hint", text: s.note }));
    return makeCollapsible(panel, "sec:" + key);
  }

  // ---------- TableKit column headers (the standard sort/filter header) ----------
  // Ported from the CarShow app / Silent Auction Manager js/table.js. Every column title gets a ▼ button
  // that opens a panel: Sort A→Z, Sort Z→A, Clear Filter, and a checklist of the column's values with
  // (Select All). tkFillHeader() builds one header cell from a small config; tkEnhance() applies the
  // header to an already-built static table (rows are hidden / reordered in place, "Total" rows stay put
  // and are re-summed for the rows left showing). Sort/filter choices live in state.tkTables[key].
  var tkSeq = 0;
  function tkCloseAll() {
    Array.prototype.forEach.call(document.querySelectorAll(".tk-dropdown.open"), function (p) { p.classList.remove("open"); });
  }
  function tkBindClose() {
    if (window._tkCloseBound) return;
    window._tkCloseBound = true;
    document.addEventListener("click", tkCloseAll);
  }
  // cfg: { label, num, getSort() -> 1|-1|0, setSort(dir), getValues() -> [string], getChecked() -> Set|null,
  //        setChecked(Set|null) }. Returns { refresh() } which re-reads the sort/filter marks.
  function tkFillHeader(th, cfg) {
    tkBindClose();
    th.textContent = "";
    var drop = el("button", { type: "button", class: "tk-drop-btn", "aria-label": "Sort and filter " + cfg.label, "aria-haspopup": "true" }, ["▼"]);
    var inner = el("div", { class: "tk-th-inner" + (cfg.num ? " tk-num" : "") }, [el("span", { class: "tk-th-label", text: cfg.label }), drop]);
    var asc = el("button", { type: "button", class: "tk-sort-btn" }, ["▲  Sort A → Z"]);
    var desc = el("button", { type: "button", class: "tk-sort-btn" }, ["▼  Sort Z → A"]);
    var clr = el("button", { type: "button", class: "tk-sort-btn" }, ["✕  Clear Filter"]);
    var listWrap = el("div", { class: "tk-checklist-wrap" });
    var panel = el("div", { class: "tk-dropdown" }, [asc, desc, clr, el("div", { class: "tk-dropdown-divider" }), listWrap]);
    function refresh() {
      clr.disabled = !cfg.getChecked();
      var d = cfg.getSort();
      if (d) inner.setAttribute("data-sort", d === 1 ? "asc" : "desc"); else inner.removeAttribute("data-sort");
      asc.classList.toggle("active", d === 1);
      desc.classList.toggle("active", d === -1);
      inner.setAttribute("data-filtered", cfg.getChecked() ? "true" : "false");
    }
    function buildList() {
      listWrap.innerHTML = "";
      var vals = cfg.getValues().slice().sort(function (p, q) { return p.localeCompare(q, undefined, { numeric: true, sensitivity: "base" }); });
      function item(text, checked, isAll) {
        var cb = el("input", { type: "checkbox" });
        cb.checked = checked;
        listWrap.appendChild(el("label", { class: "tk-checklist-item" + (isAll ? " tk-checklist-all" : "") }, [cb, el("span", { text: text })]));
        return cb;
      }
      var cur = cfg.getChecked();
      var allCb = item("(Select All)", !cur, true);
      allCb.addEventListener("change", function () { cfg.setChecked(allCb.checked ? null : new Set()); refresh(); buildList(); });
      vals.forEach(function (v) {
        var cb = item(v || "(blank)", !cur || cur.has(v), false);
        cb.addEventListener("change", function () {
          var set = cfg.getChecked() || new Set(vals);
          if (cb.checked) set.add(v); else set.delete(v);
          cfg.setChecked(set.size === vals.length ? null : set);
          var a2 = listWrap.querySelector(".tk-checklist-all input");
          if (a2) a2.checked = !cfg.getChecked();
          refresh();
        });
      });
    }
    function sortClick(dir) { cfg.setSort(cfg.getSort() === dir ? 0 : dir); refresh(); panel.classList.remove("open"); }
    asc.addEventListener("click", function () { sortClick(1); });
    desc.addEventListener("click", function () { sortClick(-1); });
    clr.addEventListener("click", function () { cfg.setChecked(null); refresh(); buildList(); });
    drop.addEventListener("click", function (e) {
      e.stopPropagation();
      var was = panel.classList.contains("open");
      tkCloseAll();
      if (!was) {
        buildList();
        var rect = drop.getBoundingClientRect();
        panel.style.top = (rect.bottom + 4) + "px";
        panel.style.left = Math.max(4, Math.min(rect.left, window.innerWidth - 240)) + "px";
        panel.classList.add("open");
      }
    });
    panel.addEventListener("click", function (e) { e.stopPropagation(); });
    th.appendChild(inner);
    th.appendChild(panel);
    refresh();
    return { refresh: refresh };
  }

  // Compares two cell texts: dates, then numbers/money, then text (numeric-aware).
  function tkCompare(a, b) {
    var D = /^\d{1,2}\/\d{1,2}\/\d{2,4}|^\d{4}-\d{2}-\d{2}/;
    var da = D.test(a) ? Date.parse(a) : NaN, db = D.test(b) ? Date.parse(b) : NaN;
    if (!isNaN(da) && !isNaN(db)) return da - db;
    var NUM = /^-?\$?-?[\d,]*\.?\d+%?$/;
    var na = parseFloat(a.replace(/[$,%]/g, "")), nb = parseFloat(b.replace(/[$,%]/g, ""));
    if (!isNaN(na) && !isNaN(nb) && NUM.test(a.replace(/\s/g, "")) && NUM.test(b.replace(/\s/g, ""))) return na - nb;
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
  }

  // Adds the column-header dropdown to one static table (needs a <thead> and a <tbody>).
  function tkEnhance(table, key) {
    var thead = table.tHead, tbody = table.tBodies[0];
    if (!thead || !thead.rows.length || !tbody || table._tk) return;
    table._tk = true;
    state.tkTables = state.tkTables || {};
    var st = state.tkTables[key] || (state.tkTables[key] = { col: null, dir: 1, checked: {} });
    var hr = thead.rows[0];
    function isFixed(r) {
      if (r.classList.contains("cc-total")) return true;
      return Array.prototype.some.call(r.cells, function (c) { return c.colSpan > 1; });
    }
    function cellText(r, i) { var c = r.cells[i]; return c ? String(c.textContent).trim() : ""; }
    var all = Array.prototype.slice.call(tbody.rows);
    all.forEach(function (r, i) { r._tkIdx = i; });
    var fixed = all.filter(isFixed), data = all.filter(function (r) { return !isFixed(r); });
    var totalRows = fixed.filter(function (r) { return r.classList.contains("cc-total"); });
    var MONEY = /^-?\$[\d,]+(\.\d+)?$/, PLAIN = /^-?[\d,]*\.?\d+$/;
    function colStart(r, idx) { var n = 0; for (var k = 0; k < idx; k++) n += r.cells[k].colSpan; return n; }
    function numOf(t) { var n = parseFloat(String(t).replace(/[^0-9.\-]/g, "")); return isNaN(n) ? 0 : n; }
    var cap = null;
    function apply() {
      data.sort(function (p, q) {
        if (st.col == null) return p._tkIdx - q._tkIdx;
        return tkCompare(cellText(p, st.col), cellText(q, st.col)) * st.dir;
      });
      var anchor = null;
      for (var i = 0; i < tbody.rows.length; i++) { if (isFixed(tbody.rows[i])) { anchor = tbody.rows[i]; break; } }
      data.forEach(function (r) { tbody.insertBefore(r, anchor); });
      var filtered = false;
      data.forEach(function (r) {
        var show = Object.keys(st.checked).every(function (c) { var set = st.checked[c]; return !set || set.has(cellText(r, +c)); });
        r.style.display = show ? "" : "none";
        if (!show) filtered = true;
      });
      var visible = data.filter(function (r) { return r.style.display !== "none"; });
      if (cap) cap.style.display = Object.keys(st.checked).length ? "" : "none";
      totalRows.forEach(function (tr) {
        Array.prototype.forEach.call(tr.cells, function (c, idx) {
          if (c._tkOrig === undefined) c._tkOrig = c.textContent;
          var orig = c._tkOrig.trim(), isMoney = MONEY.test(orig);
          if (!isMoney && !PLAIN.test(orig)) return;
          if (!filtered) { c.textContent = c._tkOrig; return; }
          var col = colStart(tr, idx), sum = 0;
          visible.forEach(function (r) { sum += numOf(cellText(r, col)); });
          c.textContent = isMoney ? (sum < 0 ? "-" : "") + "$" + Math.abs(sum).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            : sum.toLocaleString(undefined, { maximumFractionDigits: 1 });
        });
      });
    }
    var heads = [];
    var clearAll = el("button", { type: "button", class: "btn no-print", style: "font-size:12px; padding:2px 8px" }, ["✕ Clear all column filters"]);
    clearAll.addEventListener("click", function () { st.checked = {}; apply(); heads.forEach(function (x) { x.refresh(); }); });
    cap = table.createCaption();
    cap.className = "tk-caption no-print";
    cap.appendChild(clearAll);
    Array.prototype.forEach.call(hr.cells, function (th, i) {
      var label = th.textContent.trim();
      if (!label) return;
      heads.push(tkFillHeader(th, {
        label: label, num: th.classList.contains("num"),
        getSort: function () { return st.col === i ? st.dir : 0; },
        setSort: function (d) { if (!d) st.col = null; else { st.col = i; st.dir = d; } apply(); heads.forEach(function (x) { x.refresh(); }); },
        getValues: function () { var seen = []; data.forEach(function (r) { var v = cellText(r, i); if (seen.indexOf(v) === -1) seen.push(v); }); return seen; },
        getChecked: function () { return st.checked[i] || null; },
        setChecked: function (set) { if (set) st.checked[i] = set; else delete st.checked[i]; apply(); }
      }));
    });
    apply();
  }
  function tkEnhanceTable(table, key) { tkEnhance(table, key); return table; }

  // ---------- Members directory ----------
  function buildMembersView() {
    var view = el("div", { class: "view" });
    if (!state.members.length) { view.appendChild(emptyRosterState()); return view; }
    view.appendChild(el("div", { class: "loadedinfo", text: state.members.length + " records" }));
    // Whole-club "Membership and growth" cards, as on the Dashboard.
    var growth = el("div", { class: "kpi-grid" });
    appendGrowthCards(growth, R.pool(state.members, { status: ["Active"] }), R.suspectJoinDates(state.members));
    if (state.view === "both") view.appendChild(el("div", { class: "hint kpi-key", text: "Figures are members / households." }));
    view.appendChild(el("h3", { class: "kpi-group", text: "Membership and growth" }));
    view.appendChild(growth);
    // Whole-club charts, as on the Dashboard: the filters below do not change them.
    var newCharts = el("div", { class: "chart-grid two" });
    appendOverviewCharts(newCharts, R.pool(state.members, { status: ["Active"] }), R.suspectJoinDates(state.members));
    view.appendChild(newCharts);
    view.appendChild(filterBar(false));
    var search = el("input", { type: "search", placeholder: "Search name, number, email, city…", value: state.search, "aria-label": "Search members" });
    var countEl = el("span", { class: "count" });
    var exp = el("button", { class: "btn" }, ["⬇ Export"]);
    var toolbar = el("div", { class: "toolbar" }, [search, countEl, el("span", { class: "spacer" }), exp]);
    view.appendChild(toolbar);
    var columns = L.visibleColumns(state.members);
    // One checkbox column per permission -- only once the Admin menu has been unlocked this session (that is
    // the only time the server sends who is approved for what).
    var permHas = {};
    if (state.dev.unlocked && state.dev.permissions) {
      state.dev.permissions.forEach(function (perm) {
        var set = {};
        perm.approved.forEach(function (r) { if (!r.revoked) set[String(r.memberNumber)] = true; });
        permHas["perm:" + perm.key] = set;
        columns = columns.concat([{ key: "perm:" + perm.key, label: perm.label, perm: true }]);
      });
    }
    if (state.reeder.some(function (r) { return !r.optedOutAt; })) {
      var rwSet = {};
      state.reeder.forEach(function (r) { if (!r.optedOutAt) rwSet[String(r.memberNumber)] = true; });
      permHas["perm:__reeder"] = rwSet;
      columns = columns.concat([{ key: "perm:__reeder", label: "Reeder Rewards", perm: true }]);
    }
    function dv(m, c) { return c.perm ? (permHas[c.key][String(m.memberNumber)] ? "✓" : "") : L.displayValue(m, c); }
    var thead = el("thead"), headRow = el("tr"), heads = [];
    state.colChecked = state.colChecked || {};
    function filterBase() {
      var f = state.filters;
      return R.pool(state.members, { includeRoles: true, status: f.status ? [f.status] : null, types: f.type ? [f.type] : null, states: f.state ? [f.state] : null, cities: f.city ? [f.city] : null })
        .filter(function (m) { return state.includeRoles || !R.isRole(m); });
    }
    function refreshHeads() { heads.forEach(function (h) { h.refresh(); }); }
    columns.forEach(function (c) {
      var th = el("th", { class: c.num ? "num" : "" });
      heads.push(tkFillHeader(th, {
        label: c.label, num: !!c.num,
        getSort: function () { return state.sortKey === c.key ? (state.sortDir === "asc" ? 1 : -1) : 0; },
        setSort: function (d) {
          if (!d) { state.sortKey = "lastName"; state.sortDir = "asc"; } else { state.sortKey = c.key; state.sortDir = d === 1 ? "asc" : "desc"; }
          renderBody(); refreshHeads();
        },
        getValues: function () { var seen = {}; filterBase().forEach(function (m) { seen[dv(m, c)] = true; }); return Object.keys(seen); },
        getChecked: function () { return state.colChecked[c.key] || null; },
        setChecked: function (set) { if (set) state.colChecked[c.key] = set; else delete state.colChecked[c.key]; renderBody(); refreshHeads(); }
      }));
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    var clrCols = el("button", { class: "btn" }, ["✕ Clear column filters"]);
    clrCols.addEventListener("click", function () { state.colChecked = {}; renderBody(); refreshHeads(); });
    toolbar.insertBefore(clrCols, toolbar.querySelector(".spacer"));
    var tbody = el("tbody"), table = el("table", { class: "grid" }, [thead, tbody]), shown = [];
    function renderBody() {
      var base = filterBase().filter(function (m) {
        return columns.every(function (c) { var set = state.colChecked[c.key]; return !set || set.has(dv(m, c)); });
      });
      clrCols.style.display = Object.keys(state.colChecked).length ? "" : "none";
      var found = L.searchMembers(base, state.search);
      if (/^perm:/.test(state.sortKey || "") && permHas[state.sortKey]) {
        var has = permHas[state.sortKey], dir = state.sortDir === "desc" ? -1 : 1;
        shown = L.sortMembers(found, "lastName", "asc").slice().sort(function (x, y) { return ((has[String(x.memberNumber)] ? 1 : 0) - (has[String(y.memberNumber)] ? 1 : 0)) * dir; });
      } else shown = L.sortMembers(found, state.sortKey, state.sortDir);
      tbody.innerHTML = "";
      shown.forEach(function (m) {
        var tr = el("tr", {}, columns.map(function (c) {
          if (c.perm) return el("td", { class: "permcell" }, dv(m, c) ? [el("input", { type: "checkbox", checked: "checked", disabled: "disabled", "aria-label": c.label + " granted" })] : []);
          return el("td", { class: c.num ? "num" : "", text: L.displayValue(m, c) });
        }));
        tr.addEventListener("click", function () { state.detailMember = m; renderDetailModal(); });
        tbody.appendChild(tr);
      });
      if (!shown.length) tbody.appendChild(el("tr", {}, [el("td", { colspan: String(columns.length), class: "empty-state", text: "No members match." })]));
      countEl.textContent = shown.length === state.members.length ? shown.length + " records" : shown.length + " of " + state.members.length + " records";
    }
    search.addEventListener("input", function () { state.search = search.value; renderBody(); });
    exp.addEventListener("click", function () { var t = memberRows(shown); download("members.csv", I.toCsv(t.header, t.rows)); });
    renderBody();
    view.appendChild(el("div", { class: "tablewrap" }, [table]));
    return view;
  }

  // Emails a server-built plain-text copy of a list. Needs the Admin menu unlocked (the server enforces it).
  function emailReport(which) {
    if (!state.dev.unlocked) { window.alert("Unlock the Admin menu first (Admin tab), then try again."); return; }
    var to = window.prompt("Email this list to (leave blank to send it to the admin mailbox):", "");
    if (to === null) return;
    devApi("report_email", { report: which, to: to.trim() }).then(function (j) {
      window.alert(j && j.ok ? (j.message || "Sent.") : ((j && j.error) || "Could not send the email."));
    }).catch(function () { window.alert("Could not reach the server. Nothing was sent."); });
  }
  function reportButtons(which, onExport) {
    var pr = el("button", { class: "btn", type: "button" }, ["🖨 Print"]);
    pr.addEventListener("click", function () { window.print(); });
    var ex = el("button", { class: "btn", type: "button" }, ["⬇ Export"]);
    ex.addEventListener("click", onExport);
    var em = el("button", { class: "btn", type: "button" }, ["✉ Email"]);
    em.addEventListener("click", function () { emailReport(which); });
    return [pr, ex, em];
  }

  // ---------- Not Logged In tab ----------
  // ClubExpress's "Members who have not logged in" report, brought in by the daily sync after the roster. The report has
  // no member number, so each row is matched to the roster by email (a couple sharing one email shows both numbers).
  function buildNotLoggedInView() {
    var view = el("div", { class: "view" });
    var d = state.nli || {};
    // Footer lines from ClubExpress (record count, page line) have no email or join date: not members.
    var rows = (d.rows || []).filter(function (r) { return String(r.email || "").trim() || String(r.joinDate || "").trim(); });
    // Match each report row to ONE roster member, whose primary member number is its household. The report's Name is
    // "Last, First (member number)". In order: (1) that member number, if the roster member's name agrees; then name +
    // email + join date; name + email; name + join date; and last, email alone. A row that matches nobody counts as its own
    // household.
    function normName(t) { return String(t || "").toLowerCase().replace(/[^a-z]/g, ""); }
    function isoOf(t) {
      var x = String(t || "").trim(), m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(x);
      if (m) return m[3] + "-" + ("0" + m[1]).slice(-2) + "-" + ("0" + m[2]).slice(-2);
      m = /^(\d{4}-\d{2}-\d{2})/.exec(x);
      return m ? m[1] : "";
    }
    function parseName(t) {
      var x = String(t || ""), num = (/\((\d+)\)\s*$/.exec(x) || [])[1] || "";
      x = x.replace(/\(\d+\)\s*$/, "").trim();
      var parts = x.split(","), last = parts[0] || "", first = parts.slice(1).join(" ");
      return { num: num, last: normName(last), first: normName(first) };
    }
    var roster = state.members || [], byNumber = {};
    roster.forEach(function (m) { if (m.memberNumber) byNumber[String(m.memberNumber)] = m; });
    function nameOk(m, pn) { return normName(m.lastName) === pn.last && (normName(m.firstName) === pn.first || pn.first.indexOf(normName(m.firstName)) === 0 || normName(m.firstName).indexOf(pn.first) === 0); }
    function matchRow(r) {
      var pn = parseName(r.name), em = String(r.email || "").trim().toLowerCase(), jd = isoOf(r.joinDate);
      var byNum = pn.num && byNumber[pn.num];
      if (byNum && nameOk(byNum, pn)) return byNum;
      var tests = [
        function (m) { return nameOk(m, pn) && em && String(m.email || "").toLowerCase() === em && jd && m.joinDate === jd; },
        function (m) { return nameOk(m, pn) && em && String(m.email || "").toLowerCase() === em; },
        function (m) { return nameOk(m, pn) && jd && m.joinDate === jd; },
        function (m) { return em && String(m.email || "").toLowerCase() === em; }
      ];
      for (var i = 0; i < tests.length; i++) {
        var hits = roster.filter(tests[i]);
        if (hits.length === 1) return hits[0];
        if (hits.length > 1 && i < 3) return hits[0];
      }
      return byNum || null;
    }
    var matched = rows.map(matchRow);
    var hh = {};
    rows.forEach(function (r, i) { var m = matched[i]; hh[m ? "h:" + (m.household || m.memberNumber) : "x:" + (String(r.email || "").trim().toLowerCase() || String(r.name || "").toLowerCase())] = true; });
    var hhCount = Object.keys(hh).length;
    var header = ["Name", "Member #", "Email", "Phone", "Location", "Join Date", "Exp Date", "Last Renewal"];
    var rowIndex = new Map(rows.map(function (r, i) { return [r, i]; }));
    function cells(r) {
      var m = matched[rowIndex.get(r)];
      return [r.name || "", m ? String(m.memberNumber || "") : "", r.email || "", r.phone || "", r.location || "", r.joinDate || "", r.expDate || "", r.lastRenewal || ""];
    }
    function exportCsv() { download("members-not-logged-in.csv", I.toCsv(header, rows.map(cells))); }
    view.appendChild(el("div", { class: "toolbar" }, [el("span", { class: "count", text: rows.length + " member" + (rows.length === 1 ? "" : "s") + " have not logged in to the club website" + (d.importedAt ? " · from ClubExpress " + fmtDateTime(d.importedAt) : "") }), el("span", { class: "spacer" })].concat(reportButtons("notloggedin", exportCsv))));
    // Percentages are of today's active membership (members / households, as on the Dashboard's Membership card).
    var activeNow = R.pool(state.members || [], { status: ["Active"] });
    // Single members: any non-couple membership type (Single, Honorary - Single, ETCC Only - Single...), as matched to the roster.
    var activeSingles = activeNow.filter(function (m) { return !R.isCouple(m); });
    var seenS = {}, singlesOut = [];
    var activeSingleSet = {}; activeSingles.forEach(function (m) { activeSingleSet[String(m.memberNumber)] = true; });
    matched.forEach(function (m) { if (m && activeSingleSet[String(m.memberNumber)] && !seenS[m.memberNumber]) { seenS[m.memberNumber] = true; singlesOut.push(m); } });
    singlesOut.sort(function (x, y) { return (x.lastName || "").localeCompare(y.lastName || "") || (x.firstName || "").localeCompare(y.firstName || ""); });
    if (rows.length) view.appendChild(el("div", { class: "kpi-grid", style: "display:flex;flex-wrap:wrap" }, [
      oneLineCard(kpi("Single members not logged in", num(singlesOut.length), "% of " + num(activeSingles.length) + " active Single members",
        function () { openList("Single members not logged in", singlesOut); }),
        activeSingles.length ? pct(singlesOut.length, activeSingles.length) : "")]));
    var nliCard = view.querySelector(".kpi-grid .kpi"); if (nliCard) { nliCard.style.flex = "0 1 auto"; nliCard.style.width = "340px"; } // wide enough that title and note take one or two lines
    // Households not logged in: households where NO active member has logged in, i.e. every active member of the household
    // (same primary member number) is on this report. A household is left out if either member has logged in.
    var notIn = {};
    matched.forEach(function (m) { if (m) notIn[String(m.memberNumber)] = true; });
    var famMembers = {};
    // Couple memberships only (singles have their own card): one per primary member number.
    var activeCouples = activeNow.filter(R.isCouple);
    activeCouples.forEach(function (m) { var k = String(m.household || m.memberNumber); (famMembers[k] = famMembers[k] || []).push(m); });
    var famList = [];
    Object.keys(famMembers).forEach(function (k) {
      var ms = famMembers[k];
      if (ms.every(function (m) { return notIn[String(m.memberNumber)]; })) famList = famList.concat(ms);
    });
    famList = famList.sort(function (x, y) { return (x.lastName || "").localeCompare(y.lastName || "") || (x.firstName || "").localeCompare(y.firstName || ""); });
    if (rows.length) {
      var famCard = oneLineCard(kpi("Couples not logged in", num(R.householdTotal(famList)),
        "neither member logged in · % of " + num(R.householdTotal(activeCouples)) + " active couples (" + num(activeCouples.length) + " members)",
        function () { openList("Couples not logged in (neither member has logged in)", famList); }),
        activeCouples.length ? pct(R.householdTotal(famList), R.householdTotal(activeCouples)) : "");
      famCard.style.flex = "0 1 auto"; famCard.style.width = "340px";
      view.querySelector(".kpi-grid").appendChild(famCard);
    }

    if (d.error) view.appendChild(el("div", { class: "errors", text: d.error + (d.errorAt ? " (" + fmtDateTime(d.errorAt) + "). The list below is from the last successful import." : "") }));
    if (!rows.length) { view.appendChild(el("div", { class: "panel empty-state", text: "No list yet. The daily sync brings in ClubExpress's \"Members who have not logged in\" report after the roster." })); return view; }
    view.appendChild(el("div", { class: "tablewrap" }, [tkEnhanceTable(el("table", { class: "grid static" }, [
      el("thead", {}, [el("tr", {}, header.map(function (h) { return el("th", { text: h }); }))]),
      el("tbody", {}, rows.map(function (r) { return el("tr", {}, cells(r).map(function (c) { return el("td", { text: c }); })); }))
    ]), "notloggedin-tab")]));
    return view;
  }

  // ---------- Access Control tab ----------
  // Every member with any kind of access (approved for at least one permission). Sent with the page to every
  // signed-in user, like the Reeder list.
  function buildAccessView() {
    var view = el("div", { class: "view" });
    var rows = state.dev.accessReport || [];
    var header = ["Name", "Member #", "Email", "Status", "Permissions", "Approved", "Active links", "Last sign-in", "Link revoked"];
    function cells(r) { return [r.name, String(r.memberNumber), r.email || "", r.status || "Active", r.permissions.join(", "), r.approvedAt ? fmtDateTime(r.approvedAt) : "", String(r.links), r.lastUsedAt ? fmtDateTime(r.lastUsedAt) : "never", r.revokedAt ? fmtDateTime(r.revokedAt) : ""]; }
    function exportCsv() { download("access-control.csv", I.toCsv(header, rows.map(cells))); }
    view.appendChild(el("div", { class: "toolbar" }, [el("span", { class: "count", text: rows.length + " member" + (rows.length === 1 ? "" : "s") + " listed (" + rows.filter(function (r) { return r.status === "Revoked"; }).length + " revoked)" }), el("span", { class: "spacer" })].concat(reportButtons("access", exportCsv))));
    if (!rows.length) { view.appendChild(el("div", { class: "panel empty-state", text: "Nobody has been approved for any permission yet. Approve members in Admin → Access Control." })); return view; }
    view.appendChild(el("div", { class: "tablewrap" }, [tkEnhanceTable(el("table", { class: "grid static" }, [
      el("thead", {}, [el("tr", {}, header.map(function (h) { return el("th", { text: h }); }))]),
      el("tbody", {}, rows.map(function (r) { return el("tr", {}, cells(r).map(function (c, i) { return el("td", { text: c }); })); }))
    ]), "access-tab")]));
    return view;
  }

  // ---------- Reeder Rewards ----------
  // Members who opted in to the Reeder Chevrolet rewards program, with their opt-in date. Managed in Developer.
  function buildReederView() {
    var view = el("div", { class: "view" });
    var byNumber = {};
    state.members.forEach(function (m) { byNumber[String(m.memberNumber)] = m; });
    var rows = state.reeder.map(function (r) { return { m: byNumber[String(r.memberNumber)], r: r}; })
      .filter(function (x) { return x.m; })
      .sort(function (a, b) { return String(b.r.addedAt || "").localeCompare(String(a.r.addedAt || "")); });
    var header = ["Member #", "Last Name", "First Name", "Email", "Phone", "Opt-In", "Opt-Out", "Status", "Status Changed"];
    function cells(x) {
      return [String(x.m.memberNumber || ""), x.m.lastName || "", x.m.firstName || "", x.m.email || "", x.m.phone || "", x.r.addedAt ? fmtDateTime(x.r.addedAt) : "", x.r.optedOutAt ? fmtDateTime(x.r.optedOutAt) : "", x.r.optedOutAt ? "Opted out" : "Opted in", x.r.statusChangedAt ? fmtDateTime(x.r.statusChangedAt) : ""];
    }
    var toolbar = el("div", { class: "toolbar" }, [el("span", { class: "count", text: rows.filter(function (x) { return !x.r.optedOutAt; }).length + " in the program, " + rows.filter(function (x) { return x.r.optedOutAt; }).length + " opted out" }), el("span", { class: "spacer" })]
      .concat(reportButtons("reeder", function () { download("reeder-rewards-members.csv", I.toCsv(header, rows.map(cells))); })));
    view.appendChild(toolbar);
    if (!rows.length) {
      view.appendChild(el("div", { class: "panel empty-state", text: "No members have opted in to the Reeder Rewards yet." }));
      return view;
    }
    view.appendChild(el("div", { class: "tablewrap" }, [tkEnhanceTable(el("table", { class: "grid static" }, [
      el("thead", {}, [el("tr", {}, header.map(function (h) { return el("th", { text: h }); }))]),
      el("tbody", {}, rows.map(function (x) {
        var tr = el("tr", {}, cells(x).map(function (c, i) { return el("td", { text: c }); }));
        tr.addEventListener("click", function () { state.detailMember = x.m; renderDetailModal(); });
        return tr;
      }))
    ]), "reeder-tab")]));
    return view;
  }

  // ---------- Monthly Meeting ----------
  // A meeting month runs from the Wednesday after one month's first Tuesday through
  // (and including) the next month's first Tuesday, the meeting day.
  function buildMeetingView() {
    var view = el("div", { class: "view meeting-view" });
    if (!state.members.length) { view.appendChild(emptyRosterState()); return view; }
    var t = today(), periods = R.meetingPeriods(t, 24), suspect = R.suspectJoinDates(state.members);
    var lastDone = periods.filter(function (p) { return p.completed; })[0];
    var sel = periods.filter(function (p) { return p.end === state.meetingEnd; })[0] || lastDone;
    var prev = periods[periods.indexOf(sel) + 1] || null, nxt = R.meetingPeriodAfter(sel.end);
    var effEnd = sel.completed ? sel.end : t; // a month still in progress counts through today
    var pool = R.pool(state.members, { status: ["Active"] }), active = pool.filter(R.isActive);
    var o = state.meetingOpts;
    var isLast = sel === lastDone;
    var joinedTitle = isLast ? "Members who joined last month" : sel.inProgress ? "Members who joined this month so far" : "Members who joined that month";

    function optLabel(p) {
      var meet = "meeting " + L.formatDate(p.end);
      if (p.inProgress) return "This month so far - " + p.label + " (" + meet + ")";
      if (p === lastDone) return "Last month - " + p.label + " (" + meet + ")";
      return "Meeting " + L.formatDate(p.end) + " - " + p.label;
    }
    var picker = select("Meeting month", periods.map(function (p) { return [p.end, optLabel(p)]; }), sel.end, function (v) { state.meetingEnd = v; renderViews(); });
    var optBar = el("div", { class: "toolbar no-print opts" }, [picker]);
    [["joined", joinedTitle], ["summary", "Summary counts"], ["renewals", "Expirations"], ["anniversaries", "Anniversaries next month"]].forEach(function (x) {
      var cb = el("input", { type: "checkbox" });
      cb.checked = !!o[x[0]];
      cb.addEventListener("change", function () { o[x[0]] = cb.checked; renderViews(); });
      optBar.appendChild(el("label", { class: "ctl" }, [cb, " " + x[1]]));
    });
    view.appendChild(optBar);

    var nm = R.newMembers(pool, sel.start, effEnd, suspect);
    var joined = nm.members.slice().sort(function (a, b) { return a.joinDate < b.joinDate ? -1 : a.joinDate > b.joinDate ? 1 : memberLine(a).localeCompare(memberLine(b)); });
    var area = el("div", { class: "report-area" });
    area.appendChild(el("div", { class: "report-head" }, [el("h2", { text: "Monthly Meeting" }),
      el("div", { class: "count", text: (isLast ? "Last month: " : sel.inProgress ? "This month so far: " : "Meeting month: ") + L.formatDate(sel.start) + " to " + L.formatDate(sel.end) + " · meeting " + L.formatDate(sel.end) + " · " + R.TZ })]));
    area.appendChild(el("div", { class: "panel explain" }, [el("strong", { text: "How the month is counted. " }),
      "A meeting month starts the Wednesday after a month's first Tuesday and ends on the next month's first Tuesday, both days included. " +
      (sel.inProgress ? "This month is still in progress, so numbers run through today (" + L.formatDate(t) + "); it ends on " + L.formatDate(sel.end) + ". " : "") +
      "Counts are for the current roster; role accounts are excluded and bulk-load join dates are left out of new-member counts. Membership is as of the month's end: for a past month it is an estimate (today's members who had joined by then, since people who left are not in the export) unless a full import was saved during that month."]));

    if (o.summary) {
      var prevNm = prev ? R.newMembers(pool, prev.start, prev.end, suspect).members : null;
      var cmp = prevNm ? R.compare(joined.length, prevNm.length) : null;
      var hAct = R.householdBreakdown(active), hNew = R.householdTotal(joined);
      var expNext = R.expiringInRange(active, nxt.start, nxt.end, t);
      var grid = el("div", { class: "kpi-grid" });
      // Membership as of the END of the chosen meeting month (today for the month in progress). A past total
      // cannot be known exactly, so it is the number of today's active members who had joined by then; an exact
      // figure from a full import saved during that month replaces it.
      var snapHit = R.snapshotSeries(state.snapshots).filter(function (x) { return x.date >= sel.start && x.date <= effEnd; }).pop();
      var atList = sel.inProgress ? active : active.filter(function (m) { return m.joinDate && m.joinDate <= effEnd; });
      if (snapHit) {
        var snapVal = viewKinds().map(function (k) { return num(k === "households" ? snapHit.households : snapHit.count); }).join("/");
        grid.appendChild(kpi("Membership", snapVal, viewWord() + " · saved import " + L.formatDate(snapHit.date) + " (exact)"));
      } else {
        var hAt = R.householdBreakdown(atList);
        grid.appendChild(kpi("Membership", mmhh(atList), viewWord() + " as of " + L.formatDate(effEnd) + (sel.inProgress ? " (today)" : " · estimate from join dates") + " · households: " + num(hAt.singleHouseholds) + " single + " + num(hAt.coupleHouseholds) + " couples", function () { openList("Membership as of " + L.formatDate(effEnd), atList); }));
      }
      grid.appendChild(kpi("New " + viewWord(), mmhh(joined), viewWord() + " · " + L.formatDate(sel.start) + " to " + L.formatDate(effEnd), function () { openList(joinedTitle, joined); }));
      if (cmp) grid.appendChild(kpi("Vs previous month", mmhhDelta(joined, prevNm), mmhh(prevNm) + " new in " + L.formatDate(prev.start) + " to " + L.formatDate(prev.end) + (cmp.pct == null ? "" : " (" + (cmp.abs >= 0 ? "+" : "") + Math.round(cmp.pct * 10) / 10 + "%)"), function () { openList("New members in previous month", prevNm); }));
      grid.appendChild(kpi("Expiring next month", mmhh(expNext), L.formatDate(nxt.start) + " to " + L.formatDate(nxt.end), function () { openList("Expiring " + nxt.label, expNext); }));
      area.appendChild(grid);
    }

    var sections = [];
    if (o.joined) {
      sections.push({ title: joinedTitle + " (" + joined.length + ")", detail: true,
        header: ["Joined", "Name", "Member #", "Membership type", "Spouse", "City", "State"],
        rows: joined.map(function (m) { return [L.formatDate(m.joinDate), memberLine(m), m.memberNumber || "", m.membershipType || "", m.spouseFirstName || "", m.city || "", m.state || ""]; }),
        members: joined.map(function (m) { return [m]; }),
        note: (nm.excludedBulkDate ? num(nm.excludedBulkDate) + " member(s) with a bulk-load join date in this range are not listed. " : "") + (nm.undated ? num(nm.undated) + " member(s) have no join date and cannot be placed in a month. " : "") + "Click a row for the member's details." });
    }
    if (o.renewals) {
      var expNext2 = R.expiringInRange(active, nxt.start, nxt.end, t), expThis = R.expiringInRange(pool, sel.start, effEnd, t);
      function expRows(list) { return list.map(function (m) { return [L.formatDate(m.expirationDate), memberLine(m), m.memberNumber || "", m.membershipType || "", m.status || ""]; }); }
      sections.push({ title: "Memberships expiring next month (" + nxt.label + ") (" + expNext2.length + ")", detail: true, header: ["Expires", "Name", "Member #", "Membership type", "Status"], rows: expRows(expNext2), members: expNext2.map(function (m) { return [m]; }),
        note: "Expiration dates in the next meeting month, for active members." });
      sections.push({ title: "Expiration dates that fell in this meeting month (" + expThis.length + ")", detail: true, header: ["Expired", "Name", "Member #", "Membership type", "Status"], rows: expRows(expThis), members: expThis.map(function (m) { return [m]; }),
        note: "Anyone listed with status Active whose date has passed still needs to renew or be updated in ClubExpress." });
    }
    if (o.anniversaries) {
      var an = R.anniversariesInRange(pool, nxt.start, nxt.end, suspect);
      sections.push({ title: "Membership anniversaries next month (" + nxt.label + ") (" + an.length + ")", detail: true, header: ["Date", "Name", "Years"], rows: an.map(function (a) { return [L.formatDate(a.date), memberLine(a.member), a.years]; }), members: an.map(function (a) { return [a.member]; }),
        note: "Only trustworthy join dates are used; bulk-load and missing dates are skipped." });
    }
    sections.forEach(function (s, i) { area.appendChild(renderSection(s, "meeting#" + s.header[0] + i)); });
    if (!o.joined && !o.summary && !o.renewals && !o.anniversaries) area.appendChild(el("div", { class: "empty-state", text: "Tick at least one item above." }));
    view.appendChild(area);

    var actions = el("div", { class: "toolbar no-print" });
    var exp = el("button", { class: "btn" }, ["⬇ Export"]);
    exp.addEventListener("click", function () {
      var out = [["Monthly Meeting"], [sel.start + " to " + effEnd + " (meeting " + sel.end + "), " + R.TZ]];
      sections.forEach(function (s) { out.push([]); out.push([s.title]); out.push(s.header); s.rows.forEach(function (r) { out.push(r); }); });
      download("monthly-meeting-" + sel.end + ".csv", out.map(function (r) { return r.map(I.csvCell).join(","); }).join("\r\n") + "\r\n");
    });
    actions.appendChild(exp);
    view.appendChild(actions);
    return view;
  }

  // ---------- Import ----------
  function buildImportView() {
    var view = el("div", { class: "view import-view" });
    var imp = state.imp;
    var panel = el("div", { class: "panel" }, [el("h3", { text: "Import ClubExpress membership data" })]);
    panel.appendChild(el("p", { class: "hint", text: "Use the ClubExpress “Additional Member Data” report export (CSV). The file is read and checked in your browser first; nothing is saved until you press Import." }));
    var file = el("input", { type: "file", accept: ".csv,text/csv", "aria-label": "Membership CSV" });
    file.addEventListener("change", function () { if (file.files[0]) readFile(file.files[0]); });
    panel.appendChild(file);
    if (imp && imp.error) panel.appendChild(el("div", { class: "errors", text: imp.error }));
    if (imp && imp.result) panel.appendChild(importResult(imp.result));
    else if (imp && imp.parsed) panel.appendChild(importPreview(imp));
    view.appendChild(makeCollapsible(panel, "import:main"));
    return view;
  }

  function readFile(f) {
    state.imp = { fileName: f.name, size: f.size };
    var reader = new FileReader();
    reader.onerror = function () { state.imp.error = "Could not read that file."; renderViews(); };
    reader.onload = function () {
      try {
        var dec = I.decodeBytes(new Uint8Array(reader.result));
        var rows = I.parseCsv(dec.text);
        if (rows.length < 2) { state.imp.error = "That file looks empty."; renderViews(); return; }
        var sug = I.suggestMapping(rows[0]);
        state.imp = { fileName: f.name, size: f.size, rows: rows, dec: dec, header: rows[0], mapping: sug.mapping, unmapped: sug.unmapped, missingRequired: sug.missingRequired, mode: null, parsed: true };
        rebuildImport();
      } catch (e) { state.imp = { error: "That file could not be read as a CSV: " + e.message }; }
      renderViews();
    };
    reader.readAsArrayBuffer(f);
  }
  function rebuildImport() {
    var imp = state.imp;
    imp.missingRequired = I.FIELDS.filter(function (f) { return f.required && (imp.mapping[f.key] === null || imp.mapping[f.key] === undefined); }).map(function (f) { return f.label; });
    if (imp.missingRequired.length) { imp.built = null; imp.diff = null; return; }
    imp.built = I.buildMembers(imp.rows, imp.mapping);
    if (imp.built.fatal) { imp.error = imp.built.warnings[0]; imp.built = null; return; }
    var cur = state.members;
    // Default: a file with most of the current roster is a full snapshot.
    if (imp.mode === null) imp.mode = (!cur.length || imp.built.members.length >= cur.length * 0.8) ? "full" : "partial";
    imp.diff = I.diffAgainst(cur, imp.built.members, imp.mode);
  }

  function importPreview(imp) {
    var box = el("div", { class: "import-preview" });
    box.appendChild(el("div", { class: "loadedinfo", text: imp.fileName + " · " + num(imp.rows.length - 1) + " data rows · " + imp.header.length + " columns · " + imp.dec.encoding + (imp.dec.replacementChars ? " · " + imp.dec.replacementChars + " damaged characters already in the file" : "") }));

    var mapRows = I.FIELDS.map(function (f) {
      var sel = el("select", { "aria-label": "Column for " + f.label });
      sel.appendChild(el("option", { value: "", text: f.required ? "— choose a column —" : "— not in file —" }));
      imp.header.forEach(function (h, i) { var o = el("option", { value: String(i), text: h }); if (imp.mapping[f.key] === i) o.selected = true; sel.appendChild(o); });
      sel.addEventListener("change", function () { imp.mapping[f.key] = sel.value === "" ? null : Number(sel.value); rebuildImport(); renderViews(); });
      return el("tr", {}, [el("td", { text: f.label + (f.required ? " *" : "") }), el("td", {}, [sel])]);
    });
    box.appendChild(el("details", { class: "support", open: imp.missingRequired.length ? "open" : null }, [el("summary", { text: "Column mapping (" + (I.FIELDS.length - mapRows.filter(function (r, i) { return imp.mapping[I.FIELDS[i].key] === null; }).length) + " of " + I.FIELDS.length + " fields matched)" }),
      el("table", { class: "grid static" }, [el("tbody", {}, mapRows)])]));
    if (imp.missingRequired.length) {
      box.appendChild(el("div", { class: "errors", text: "Choose a column for: " + imp.missingRequired.join(", ") + "." }));
      return box;
    }
    var dfn = imp.diff, b = imp.built;
    var mode = el("div", { class: "toolbar" });
    ["full", "partial"].forEach(function (mv) {
      var r = el("input", { type: "radio", name: "mode", value: mv });
      r.checked = imp.mode === mv;
      r.addEventListener("change", function () { imp.mode = mv; rebuildImport(); renderViews(); });
      mode.appendChild(el("label", { class: "ctl" }, [r, mv === "full" ? " Full snapshot — this file is the whole current roster" : " Partial update — only some members; merge into the roster"]));
    });
    box.appendChild(mode);
    box.appendChild(el("div", { class: "hint", text: imp.mode === "full" ? "A full snapshot replaces the current roster and is saved as a dated point for history reports. Members missing from it are listed below but NOT treated as resigned or expired." : "A partial update changes only the members in the file. It is logged but never used for totals over time." }));

    var stats = el("div", { class: "kpi-grid small" }, [
      kpi("Will be added", mmhh(dfn.added), "new to this site"), kpi("Will be updated", mmhh(dfn.updated), "same member, changed data"),
      kpi("Unchanged", mmhh(dfn.unchanged), ""), kpi("Rejected", num(b.rejected.length), "see reasons below"),
      kpi("Not in this file", mmhh(dfn.notInFile), imp.mode === "full" ? "stay unmarked; just absent" : "n/a for partial")
    ]);
    box.appendChild(stats);

    var review = b.members.filter(function (m) { return (m.flags || []).length; });
    if (review.length) {
      var items = review.slice(0, 12).map(function (m) { return el("li", { text: memberLine(m) + " — " + m.flags.map(flagText).join(", ") }); });
      box.appendChild(el("details", { class: "support" }, [el("summary", { text: num(review.length) + " records flagged for review (still imported)" }), el("ul", {}, items.concat(review.length > 12 ? [el("li", { text: "…and " + (review.length - 12) + " more (each member's details list their data notes after importing)" })] : []))]));
    }
    if (b.rejected.length) {
      var rl = b.rejected.slice(0, 15).map(function (r) { return el("li", { text: "Row " + r.rowNumber + ": " + r.reason }); });
      var dl = el("button", { class: "btn" }, ["⬇ Export rejected rows"]);
      dl.addEventListener("click", function () {
        download("rejected-rows.csv", I.toCsv(["Row", "Reason"].concat(imp.header), b.rejected.map(function (r) { return [r.rowNumber, r.reason].concat(r.row); })));
      });
      box.appendChild(el("details", { class: "support" }, [el("summary", { text: num(b.rejected.length) + " rows rejected" }), el("ul", {}, rl), dl]));
    }
    if (dfn.notInFile.length && imp.mode === "full") {
      var nl = dfn.notInFile.slice(0, 10).map(function (m) { return el("li", { text: memberLine(m) + (m.memberNumber ? " (#" + m.memberNumber + ")" : "") }); });
      box.appendChild(el("details", { class: "support" }, [el("summary", { text: num(dfn.notInFile.length) + " current members are not in this file" }), el("ul", {}, nl)]));
    }
    var go = el("button", { class: "btn primary" }, ["Import " + num(b.members.length) + " members"]);
    go.addEventListener("click", function () { commitImport(go); });
    box.appendChild(el("div", { class: "toolbar" }, [go, el("span", { class: "hint", text: imp.mode === "full" ? "Replaces the current roster of " + num(state.members.length) + "." : "Merges into the current roster of " + num(state.members.length) + "." })]));
    return box;
  }

  function commitImport(btn) {
    var imp = state.imp;
    btn.disabled = true; btn.textContent = "Importing…";
    fetch(SITE.importUrl, {
      method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": SITE.csrf || "" }, credentials: "same-origin",
      body: JSON.stringify({ mode: imp.mode, sourceFile: imp.fileName, members: imp.built.members, rejected: imp.built.rejected })
    }).then(function (res) { return res.json().then(function (j) { return { ok: res.ok, body: j }; }); })
      .then(function (r) {
        if (r.ok && r.body.ok) { imp.result = r.body; delete imp.parsed; } else imp.error = (r.body && r.body.error) || "The import failed.";
        renderViews();
      }).catch(function () { imp.error = "Could not reach the server. Nothing was saved."; renderViews(); });
  }

  function importResult(res) {
    var box = el("div", { class: "import-result" }, [
      el("div", { class: "success", text: "Import complete (" + (res.mode === "full" ? "full snapshot" : "partial update") + "): " + num(res.added) + " added, " + num(res.updated) + " updated, " + num(res.unchanged) + " unchanged, " + num(res.rejected) + " rejected." })
    ]);
    if (res.rejected) box.appendChild(el("a", { class: "btn", href: SITE.importUrl + "?download=rejected&batch=" + encodeURIComponent(res.batch) }, ["⬇ Download rejected rows"]));
    var reload = el("button", { class: "btn primary" }, ["View dashboard"]);
    reload.addEventListener("click", function () { try { history.replaceState(null, "", "#dashboard"); } catch (e) { /* ignore */ } location.reload(); });
    box.appendChild(reload);
    return box;
  }

  // ---------- Total members / households over time ----------
  // Built from today's roster (current members by recorded join date) plus exact totals from the full
  // imports saved by this site. The first is NOT the club's past membership: see totalsIntro().
  function totalsData(preset, activePool) {
    var t = today(), p = R.period(preset, t, "rolling");
    var snaps = R.snapshotSeries(state.snapshots).filter(function (x) { return x.date >= p.start && x.date <= p.end; });
    return { p: p, gran: R.granularityFor(preset), pts: R.totalsOverTime(activePool, p.start, p.end, R.granularityFor(preset)), snaps: snaps };
  }
  // kind: "members" | "households" | "both" (both lines on one chart, sharing the y-axis).
  function totalsNode(td, kind, height) {
    var kinds = kind === "both" ? ["members", "households"] : [kind], series = [];
    kinds.forEach(function (k) {
      var isH = k === "households", pre = kinds.length > 1 ? (isH ? "Households" : "Members") : "Current " + k;
      series.push({ name: pre + " (by recorded join date)", color: C.COLORS[isH ? 3 : 1], points: td.pts.map(function (x) {
        var v = isH ? x.households : x.members;
        return { date: x.date, count: v, tip: L.formatDate(x.date) + ": " + num(v) + " " + k, list: x.list };
      }) });
    });
    return C.timeLine(series, { start: td.p.start, end: td.p.end, height: height || 280, ariaLabel: "Total " + (kind === "both" ? "members and households" : kind) + " over time",
      onSelect: function (pt) { if (pt.list && pt.list.length) openList(pt.tip, pt.list); } });
  }
  function totalsIntro(td, suspect) {
    var bulk = Object.keys(suspect).map(function (d) { return L.formatDate(d) + " (" + suspect[d] + " members)"; });
    return "Each point is how many of today's active members had a recorded join date on or before that date (" + td.p.label + ", " + L.formatDate(td.p.start) + " to " + L.formatDate(td.p.end) + "). " +
      "Members who have since left are not in today's export, so earlier points understate the club's real past totals" +
      (bulk.length ? ", and the bulk-load join date" + (bulk.length > 1 ? "s " : " ") + bulk.join(", ") + (bulk.length > 1 ? " show" : " shows") + " up as a sudden jump that is not real growth" : "") + ".";
  }

  // ---------- Full-page chart view (opened from a dashboard chart card) ----------
  var CHART_PRESETS = [["1m", "Last month"], ["3m", "Last 3 months"], ["6m", "Last 6 months"], ["12m", "Last year"], ["24m", "Last 2 years"], ["60m", "Last 5 years"], ["120m", "Last 10 years"], ["all", "Since 1958"]];
  function openChartPage(kind) {
    state.chartPage = { kind: kind, preset: (state.chartPage && state.chartPage.preset) || "12m" };
    renderChartPage();
  }
  function closeChartPage() { state.chartPage = null; renderChartPage(); }
  function renderChartPage() {
    var host = $("#chartPageHost");
    if (!host) return;
    host.innerHTML = "";
    document.body.classList.toggle("report-open", !!state.chartPage);
    var cp = state.chartPage;
    if (!cp) return;
    var t = today(), p = R.period(cp.preset, t, "rolling"), suspect = R.suspectJoinDates(state.members);
    var pool = peoplePoolFiltered(), isAll = cp.preset === "all", gran = R.granularityFor(cp.preset);
    var granWord = { week: "week", month: "month", year: "year" }[gran];
    var title, chart, header, rows, members, intro;

    if (cp.kind === "tot") {
      var td = totalsData(cp.preset, pool.filter(R.isActive));
      title = state.view === "households" ? "Total households over time" : "Total membership over time";
      intro = totalsIntro(td, suspect);
      chart = totalsNode(td, state.view, 380);
      header = ["Date", "Members", "Households", "Source"];
      rows = td.pts.map(function (x, i) { return [L.formatDate(x.date), x.members, x.households, i === td.pts.length - 1 ? "today's roster" : i === 0 ? "period start" : "recorded join dates"]; });
      members = td.pts.map(function (x) { return x.list; });
    } else if (cp.kind === "htype") {
      // Households by membership type among current active members who joined in the period.
      // "Since 1958" is every current active member, including those without a usable join date.
      var act = pool.filter(R.isActive);
      var inWin = isAll ? act : R.newMembers(act, p.start, p.end, suspect).members;
      var hb = R.householdBreakdown(inWin), ht = R.householdsByType(inWin);
      title = "Households by membership type";
      intro = isAll ? "All current active members (no date filter): " + mmhh(inWin) + " members/households."
        : "Current active members who joined " + L.formatDate(p.start) + " to " + L.formatDate(p.end) + ": " + mmhh(inWin) + " members/households. Bulk-load join dates are left out.";
      chart = C.bar(ht, { height: 380, ariaLabel: title, onSelect: function (d) { openList("Households: " + d.label, d.members); } });
      header = ["Membership type", "Members", "Households", "% of households"];
      rows = ht.map(function (x) { return [x.label, x.people, x.count, pct(x.count, hb.total)]; }).concat([["Total", inWin.length, hb.total, "100%"]]);
      members = ht.map(function (x) { return x.members; }).concat([inWin]);
    } else {
      var buckets = R.bucketsNew(pool, p.start, p.end, suspect, gran);
      var nm = R.newMembers(pool, p.start, p.end, suspect);
      var isH = cp.kind === "hnew";
      var data = buckets.map(function (b) { return { key: b.key, label: b.label, count: isH ? R.householdTotal(b.members) : b.count, members: b.members }; });
      title = (isH ? "New households by " : "New members by ") + granWord;
      intro = mmhh(nm.members) + " members/households joined " + L.formatDate(p.start) + " to " + L.formatDate(p.end) + " (bars by " + granWord + (gran === "week" ? ", each starting on the date shown" : "") + "). " +
        (nm.excludedBulkDate ? num(nm.excludedBulkDate) + " members with a bulk-load join date are left out. " : "") + (nm.undated ? num(nm.undated) + " have no join date. " : "") +
        (isH ? "A household is everyone who shares a primary member number in the ClubExpress import." : "");
      chart = C.bar(data, { height: 380, ariaLabel: title, onSelect: function (d) { openList("New members — " + d.label, d.members); } });
      header = [gran === "week" ? "Week starting" : gran === "month" ? "Month" : "Year", "Members", "Households", "Cumulative " + (isH ? "households" : "members")];
      var cum = 0;
      rows = buckets.map(function (b) { cum += isH ? R.householdTotal(b.members) : b.count; return [b.label, b.count, R.householdTotal(b.members), cum]; });
      rows.push(["Total", nm.members.length, R.householdTotal(nm.members), ""]);
      members = buckets.map(function (b) { return b.members; }); members.push(nm.members);
    }

    var back = el("button", { class: "btn" }, ["← Back"]);
    back.addEventListener("click", closeChartPage);
    var presetSel = select("Period", CHART_PRESETS, cp.preset, function (v) { cp.preset = v; renderChartPage(); });
    var pr = el("button", { class: "btn" }, ["🖨 Print"]);
    pr.addEventListener("click", function () { window.print(); });
    var exp = el("button", { class: "btn" }, ["⬇ Export"]);
    exp.addEventListener("click", function () {
      var out = [[title], [p.label + " (" + p.start + " to " + p.end + "), " + R.TZ], [], header].concat(rows);
      download("chart-" + cp.kind + "-" + cp.preset + ".csv", out.map(function (r) { return r.map(I.csvCell).join(","); }).join("\r\n") + "\r\n");
    });
    var head = el("div", { class: "api-page-head no-print" }, [el("div", { class: "left" }, [back]), el("h2", { text: title }), el("div", { class: "right" }, [presetSel, exp, pr])]);

    var table = el("table", { class: "grid static" }, [
      el("thead", {}, [el("tr", {}, header.map(function (h, i) { return el("th", { text: h, class: i ? "num" : "" }); }))]),
      el("tbody", {}, rows.map(function (r, i) {
        var tr = el("tr", { class: String(r[0]) === "Total" ? "cc-total" : "" }, r.map(function (c, ci) { return el("td", { text: String(c), class: ci ? "num" : "" }); }));
        if (members[i] && members[i].length) { tr.classList.add("click"); tr.addEventListener("click", function () { openList(title + " — " + r[0], members[i]); }); }
        return tr;
      }))
    ]);
    tkEnhance(table, "chartpage:" + cp.kind + ":" + cp.preset);
    var body = el("div", { class: "api-page-inner wide" }, [
      el("div", { class: "report-head" }, [el("h2", { text: title }), el("div", { class: "count", text: p.label + " · " + R.TZ + " · as of " + L.formatDate(t) })]),
      el("div", { class: "panel explain" }, [intro]),
      el("div", { class: "panel chart-panel" }, [chart]),
      el("div", { class: "panel" }, [el("h3", { text: "Supporting table" }), el("div", { class: "tablewrap" }, [table]),
        el("div", { class: "hint", text: "Click a row or bar for the members behind it. Cards and tables show members/households; a household is everyone who shares a primary member number (a single member or a couple)." })])
    ]);
    host.appendChild(el("div", { class: "api-page", role: "dialog", "aria-modal": "true", "aria-label": title }, [head, el("div", { class: "api-page-body" }, [body])]));
  }

  // ---------- Developer (password protected) ----------
  // Passwords are typed into password fields, sent once over HTTPS to
  // developer.php, and never kept in `state`. The server stores only hashes.
  var MIN_PASSWORD = 8;
  function devApi(action, payload) {
    var body = { action: action };
    Object.keys(payload || {}).forEach(function (k) { body[k] = payload[k]; });
    return fetch(SITE.developerUrl || "developer.php", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": SITE.csrf || "" }, body: JSON.stringify(body)
    }).then(function (res) { return res.json().then(function (j) { j.httpStatus = res.status; return j; }); });
  }
  function applyDev(j, keepMessage) {
    state.dev.loading = false;
    if (j && j.ok) {
      state.dev.unlocked = !!j.unlocked;
      state.dev.system = j.system || null;
      if (j.sync) { state.sync = j.sync; state.dev.sync = j.sync; }
      if (j.mail) state.dev.mail = j.mail;
      if (j.syncLog) state.dev.syncLog = j.syncLog;
      if (j.accessLinks) state.dev.accessLinks = j.accessLinks;
      if (j.permissions) state.dev.permissions = j.permissions;
      if (j.accessReport) state.dev.accessReport = j.accessReport;
      if (j.accessLog) state.dev.accessLog = j.accessLog;
      if (j.emailLog) state.dev.emailLog = j.emailLog;
      if (j.dashmail) state.dev.dashmail = j.dashmail;
      if (j.membmail) state.dev.membmail = j.membmail;
      if (j.waivers) state.dev.waivers = j.waivers;
      if (j.jobNotify) state.dev.jobNotify = j.jobNotify;
      if (j.reeder) { state.dev.reeder = j.reeder; state.reeder = j.reeder.members.map(function (r) { return { memberNumber: r.memberNumber, addedAt: r.addedAt, optedOutAt: r.optedOutAt || null, statusChangedAt: r.statusChangedAt || null }; }); }
      state.dev.error = "";
      state.dev.message = keepMessage ? (j.message || "") : "";
    } else {
      state.dev.error = (j && j.error) || "Something went wrong.";
      if (j && j.httpStatus === 403 && /locked/i.test(state.dev.error)) { state.dev.unlocked = false; state.dev.system = null; }
    }
    if (state.tab === "developer") renderViews();
  }
  function openDeveloper() {
    state.dev.error = ""; state.dev.message = "";
    state.dev.loading = true;
    selectTab("developer");
    devApi("status").then(function (j) { applyDev(j); }).catch(function () { state.dev.loading = false; state.dev.error = "Could not reach the server."; renderViews(); });
  }
  function passwordField(label, autocomplete) {
    var input = el("input", { type: "password", autocomplete: autocomplete || "off", "aria-label": label, maxlength: "200" });
    return { input: input, row: el("label", { class: "ctl stack" }, [label, input]) };
  }
  // Runs one password-changing form: validates, posts, clears the fields.
  function passwordForm(title, help, fields, action, buildPayload, submitLabel) {
    var msg = el("div", { class: "hint", role: "status" });
    var btn = el("button", { class: "btn primary", type: "submit" }, [submitLabel]);
    var form = el("form", { class: "panel pw-form", autocomplete: "off" }, [el("h3", { text: title }), el("div", { class: "hint", text: help })]);
    fields.forEach(function (f) { form.appendChild(f.row); });
    form.appendChild(el("div", { class: "toolbar" }, [btn]));
    form.appendChild(msg);
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var newPw = fields[fields.length - 2].input.value, last = fields[fields.length - 1].input.value;
      if (newPw.length < MIN_PASSWORD) { msg.className = "errors"; msg.textContent = "Use at least " + MIN_PASSWORD + " characters."; return; }
      if (newPw !== last) { msg.className = "errors"; msg.textContent = "The two new passwords don't match."; return; }
      btn.disabled = true; msg.className = "hint"; msg.textContent = "Saving…";
      devApi(action, buildPayload()).then(function (j) {
        btn.disabled = false;
        if (j && j.ok) {
          fields.forEach(function (f) { f.input.value = ""; });
          state.dev.system = j.system || state.dev.system;
          msg.className = "success"; msg.textContent = j.message || "Saved.";
          renderSystemCheck();
        } else { msg.className = "errors"; msg.textContent = (j && j.error) || "Could not save."; if (j && j.httpStatus === 403) { state.dev.unlocked = false; renderViews(); } }
      }).catch(function () { btn.disabled = false; msg.className = "errors"; msg.textContent = "Could not reach the server. Nothing was changed."; });
    });
    return makeCollapsible(form, "dev:" + title);
  }
  function renderSystemCheck() {
    var host = $("#devSystem");
    if (!host) return;
    host.innerHTML = "";
    var s = state.dev.system;
    if (!s) return;
    var rows = [
      ["PHP version", s.phpVersion], ["Data folder writable", s.dataFolderWritable ? "Yes" : "NO — imports cannot be saved"],
      ["Roster file", s.rosterFilePresent ? s.rosterRecords + " records" : "None yet"], ["Last import", s.lastImport ? fmtDateTime(s.lastImport) : "—"],
      ["Saved full-import snapshots", String(s.snapshots)], ["Import batches logged", String(s.importBatches)],
      ["Website password stored in", s.websitePasswordSource], ["Admin password", s.developerPasswordIsInitial ? "Still the INITIAL password — change it" : "Changed"],
      ["Passwords last changed", s.passwordsUpdatedAt ? fmtDateTime(s.passwordsUpdatedAt) : "Never"],
      ["Website login idle timeout", s.sessionIdleHours + " hours"], ["Admin unlock idle timeout", s.developerIdleMinutes + " minutes"], ["Connection is HTTPS", s.https ? "Yes" : "No"], ["Emailed password recovery", s.recoveryEmail]
    ];
    host.appendChild(el("table", { class: "grid static" }, [el("tbody", {}, rows.map(function (r) { return el("tr", {}, [el("td", { text: r[0] }), el("td", { text: r[1] })]); }))]));
  }

  // The "email the result of each run" settings inside a job's own card: off, only failures, or every run, and who gets it.
  function resultEmailBox(job) {
    var jn = state.dev.jobNotify || {}, mode = (jn.jobs || {})[job] || "off", who = (jn.to || {})[job] || "";
    var box = el("div", {}, [el("h4", { text: "Job result email" }),
      el("div", { class: "hint", text: "Emails what ran, whether it worked and, if not, why and how to correct it." + (job === "waivers" ? " It also lists the names of the members who had a waiver." : "") + (job === "sync" ? " The data import can run often, so \"Failures only\" is usually enough." : "") })]);
    var msg = el("div", { class: "hint", role: "status" });
    state.dev.jobNotifyNote = state.dev.jobNotifyNote || {};
    if (state.dev.jobNotifyNote[job]) { msg.className = "success"; msg.textContent = state.dev.jobNotifyNote[job]; delete state.dev.jobNotifyNote[job]; }
    var sel = el("select", { "aria-label": "Email the result" }, [el("option", { value: "off", text: "Off" }), el("option", { value: "fail", text: "Failures only" }), el("option", { value: "all", text: "Every run" })]);
    sel.value = mode;
    var to = el("textarea", { rows: "2", "aria-label": "Result email recipients", placeholder: "One email address per line (blank = admin mailbox)", style: "width:100%;max-width:460px;font-family:inherit;font-size:14px;padding:8px 10px;border:1px solid #e3e6ea;border-radius:7px" });
    to.value = who;
    var save = el("button", { class: "btn", type: "button" }, ["Save result email"]);
    save.addEventListener("click", function () {
      save.disabled = true; msg.className = "hint"; msg.textContent = "Saving…";
      devApi("jobnotify_save", { job: job, mode: sel.value, recipients: to.value }).then(function (j) {
        save.disabled = false;
        if (j && j.ok) { state.dev.jobNotifyNote[job] = "Result email setting saved."; applyDev(j, false); }
        else { msg.className = "errors"; msg.textContent = (j && j.error) || "Could not save."; }
      }).catch(function () { save.disabled = false; msg.className = "errors"; msg.textContent = "Could not reach the server. Nothing was changed."; });
    });
    box.appendChild(el("div", { class: "toolbar" }, [el("label", { class: "ctl" }, ["Email the result ", sel])]));
    box.appendChild(el("label", { class: "ctl stack" }, ["Send results to", to]));
    box.appendChild(el("div", { class: "toolbar" }, [save]));
    box.appendChild(msg);
    return box;
  }

  // Marks a job history table for the narrow layout; the named columns wrap (call before tkEnhanceTable).
  function runsTable(table) {
    table.classList.add("runs");
    var long = ["Details", "How to correct", "Emails found", "Members with waivers"], at = [];
    [].forEach.call(table.querySelectorAll("thead th"), function (th, i) { if (long.indexOf(th.textContent) !== -1) at.push(i); });
    [].forEach.call(table.querySelectorAll("tr"), function (tr) { at.forEach(function (i) { if (tr.children[i]) tr.children[i].classList.add("wrap"); }); });
    return table;
  }

  // The Delete button at the end of a job history row.
  function deleteRunCell(job, run) {
    var btn = el("button", { class: "btn", type: "button" }, ["Delete"]);
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      if (!window.confirm("Delete this history row (" + fmtDateTime(run.at) + ")? Only the row is removed; this cannot be undone.")) return;
      btn.disabled = true;
      devApi("job_history_delete", { job: job, at: run.at, message: String(run.message || run.note || "") }).then(function (j) {
        btn.disabled = false;
        if (j && j.ok) applyDev(j, false); else window.alert((j && j.error) || "Could not delete that row.");
      }).catch(function () { btn.disabled = false; window.alert("Could not reach the server. Nothing was deleted."); });
    });
    return el("td", {}, [btn]);
  }

  // "View email" in the waiver history: the very email, shown here, whatever Gmail account the browser is signed in to.
  function showFoundEmail(m, when) {
    function close() { var o = document.getElementById("foundEmailModal"); if (o) o.remove(); }
    close();
    var closeBtn = el("button", { class: "btn", type: "button" }, ["Close"]);
    closeBtn.addEventListener("click", close);
    function line(label, value) { return el("div", {}, [el("b", { text: label + ": " }), value || "—"]); }
    var body = el("pre", { style: "white-space:pre-wrap;word-break:break-word;font-family:inherit;font-size:14px;background:#f6f7f9;border:1px solid #e3e6ea;border-radius:7px;padding:12px;margin:10px 0 0" });
    body.textContent = m.body || "(This email has no text.)";
    var card = el("div", { class: "modal-body", style: "background:#fff;border-radius:10px;padding:18px;max-width:760px;width:92%;max-height:86vh;overflow:auto;line-height:1.6" }, [
      el("div", { class: "toolbar" }, [el("h3", { text: "Email", style: "margin:0" }), el("span", { class: "spacer" }), closeBtn]),
      line("Date", when), line("From", m.from), line("Subject", m.subject), line("Attachments", (m.attachments || []).join(", ") || "none"), body]);
    var overlay = el("div", { id: "foundEmailModal", style: "position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:1000" }, [card]);
    overlay.addEventListener("click", function (e) { if (e.target === overlay) close(); });
    document.body.appendChild(overlay);
  }

  function buildDeveloperView() {
    var view = el("div", { class: "view dev-view" });
    var d = state.dev;
    var head = el("div", { class: "report-head" }, [el("h2", { text: "Admin" })]);
    view.appendChild(head);
    if (d.loading) { view.appendChild(el("div", { class: "panel hint", text: "Loading…" })); return view; }
    if (d.error && d.unlocked) view.appendChild(el("div", { class: "errors", text: d.error }));
    if (!d.unlocked) {
      var pw = passwordField("Admin password", "off");
      var go = el("button", { class: "btn primary", type: "submit" }, ["Unlock"]);
      var form = el("form", { class: "panel pw-form", autocomplete: "off" }, [el("h3", { text: "Admin password required" }),
        el("div", { class: "hint", text: "This area changes passwords and shows server details. It stays unlocked for 30 idle minutes." }), pw.row, el("div", { class: "toolbar" }, [go]), el("div", { class: "hint" }, [el("a", { href: "dev-forgot-password.php" }, ["Forgot the developer password?"])])]);
      if (d.error) form.appendChild(el("div", { class: "errors", text: d.error }));
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        if (!pw.input.value) return;
        go.disabled = true;
        devApi("unlock", { password: pw.input.value }).then(function (j) { pw.input.value = ""; applyDev(j); })
          .catch(function () { d.error = "Could not reach the server."; renderViews(); });
      });
      view.appendChild(form);
      setTimeout(function () { try { pw.input.focus(); } catch (e) { /* ignore */ } }, 0);
      return view;
    }
    if (d.system && d.system.developerPasswordIsInitial) {
      view.appendChild(el("div", { class: "errors", text: "The Admin password is still the initial one. Change it below." }));
    }
    var lock = el("button", { class: "btn" }, ["🔒 Lock Admin menu"]);
    lock.addEventListener("click", function () { devApi("lock").then(function (j) { applyDev(j); }); });
    view.appendChild(el("div", { class: "toolbar" }, [lock]));

    var adminSec = {};
    var n1 = passwordField("New website password", "new-password"), n2 = passwordField("Confirm new website password", "new-password");
    adminSec.sitePw = (passwordForm("Change website login password",
      "The password everyone uses to open this site. Changing it signs out all other browsers immediately. At least " + MIN_PASSWORD + " characters.",
      [n1, n2], "change_site_password", function () { return { newPassword: n1.input.value }; }, "Change website password"));

    var d1 = passwordField("New Admin password", "new-password"), d2 = passwordField("Confirm new Admin password", "new-password");
    adminSec.adminPw = (passwordForm("Change Admin password",
      "The password for this Admin area; it also opens the website once it has been changed. At least " + MIN_PASSWORD + " characters.",
      [d1, d2], "change_dev_password", function () { return { newPassword: d1.input.value }; }, "Change Admin password"));

    // Renewal dates: month and day only. Memberships expire on the END date; the window repeats every year.
    var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    function mdPicker(label, value) {
      var ms = el("select", { "aria-label": label + " month" }), ds = el("select", { "aria-label": label + " day" });
      MONTHS.forEach(function (n, i) { var o = el("option", { value: String(i + 1), text: n }); if (i + 1 === Number(value.slice(0, 2))) o.selected = true; ms.appendChild(o); });
      for (var i = 1; i <= 31; i++) { var o = el("option", { value: String(i), text: String(i) }); if (i === Number(value.slice(3))) o.selected = true; ds.appendChild(o); }
      function two(n) { return (Number(n) < 10 ? "0" : "") + Number(n); }
      return { month: ms, day: ds, row: el("div", { class: "toolbar" }, [el("strong", { text: label }), ms, ds]), get: function () { return two(ms.value) + "-" + two(ds.value); } };
    }
    var rStart = mdPicker("Renewals start", state.settings.renewalStart), rEnd = mdPicker("Renewals end (memberships expire)", state.settings.renewalEnd), rAuto = mdPicker("New member auto renewal", state.settings.autoRenewDate), rSnap = mdPicker("Membership renew snapshot", state.settings.renewalSnapshot);
    var rMsg = el("div", { class: "hint", role: "status" }), rPrev = el("div", { class: "hint" });
    function rValid(v) { var m = Number(v.slice(0, 2)), d = Number(v.slice(3)); return d <= new Date(Date.UTC(2001, m, 0)).getUTCDate(); }
    function rPreview() {
      var a = rStart.get(), b = rEnd.get();
      if (!rValid(a) || !rValid(b)) { rPrev.textContent = "That month does not have that many days."; return; }
      var w = R.renewalWindow(today(), { start: a, end: b });
      rPrev.textContent = "Current renewal window: " + L.formatDate(w.start) + " to " + L.formatDate(w.end) + " (" + (w.open ? "open now" : "closed; next opens " + L.formatDate(w.nextStart)) + "). Members who have renewed expire " + L.formatDate(w.target) + " or later.";
    }
    [rStart.month, rStart.day, rEnd.month, rEnd.day, rAuto.month, rAuto.day, rSnap.month, rSnap.day].forEach(function (x) { x.addEventListener("change", rPreview); });
    // Each year from 2024 can have its own start and end (past years may have differed); a year left on the
    // general dates above is not stored.
    var yearRows = [], yearBox = el("div"), addYearBtn = el("button", { class: "btn primary", type: "button", style: "margin:6px 0 12px" });
    function addYearRow(yy) {
      var yo = state.settings.renewalYears[yy] || {}, r = { year: yy, start: mdPicker(yy + " renewals start", yo.start || state.settings.renewalStart), end: mdPicker(yy + " renewals end", yo.end || state.settings.renewalEnd) };
      yearRows.push(r);
      yearBox.appendChild(el("div", {}, [r.start.row, r.end.row]));
      addYearBtn.textContent = "Add " + (yy + 1) + " renewal dates";
    }
    // The button adds the next year; press Save renewal dates to keep it.
    // Rows run from 2025 through this year, or through the latest year that has saved dates (e.g. next year, once added).
    var lastYear = Number(today().slice(0, 4));
    Object.keys(state.settings.renewalYears || {}).forEach(function (y) { if (Number(y) > lastYear) lastYear = Number(y); });
    for (var yy = 2025; yy <= lastYear; yy++) addYearRow(yy);
    addYearBtn.addEventListener("click", function () { addYearRow(yearRows[yearRows.length - 1].year + 1); });
    var rSave = el("button", { class: "btn primary", type: "submit" }, ["Save renewal dates"]);
    var rForm = el("form", { class: "panel pw-form" }, [el("h3", { text: "Renewal dates" }),
      el("div", { class: "hint", text: "When the club's renewal window opens and closes each year. Memberships expire on the end date; the Renewed / Left to renew / Expired cards use these dates." }),
      rAuto.row, rSnap.row, el("h4", { text: "Renewal dates by year (2025 on)" }), el("div", { class: "hint", text: "The renewal start and end for each year. This year's dates also drive the Dashboard cards." })].concat([yearBox, addYearBtn], [ el("div", { class: "hint", text: "The snapshot date is when the Renewals bar chart counts members (compared with the day before the renewal start date of the year before). People who join after the new member auto renewal date are renewed automatically for next year, so the Renewals tab leaves them out of that year's renewal rate." }), el("div", { class: "toolbar" }, [rSave]), rMsg]));
    rForm.addEventListener("submit", function (e) {
      e.preventDefault();
      // The general start/end are taken from this year's row; every listed year is stored.
      var thisRow = yearRows.filter(function (r) { return r.year === Number(today().slice(0, 4)); })[0];
      var a = thisRow ? thisRow.start.get() : rStart.get(), b = thisRow ? thisRow.end.get() : rEnd.get(), c = rAuto.get(), sn = rSnap.get(), ys = {}, yokay = true;
      Object.keys(state.settings.renewalYears).forEach(function (y) { if (Number(y) < 2025) ys[y] = state.settings.renewalYears[y]; }); // years no longer shown keep their saved dates
      yearRows.forEach(function (r) {
        var ya = r.start.get(), yb = r.end.get();
        if (!rValid(ya) || !rValid(yb)) yokay = false;
        else ys[r.year] = { start: ya, end: yb };
      });
      if (!yokay) { rMsg.className = "errors"; rMsg.textContent = "A month in the by-year dates does not have that many days."; return; }
      if (!rValid(a) || !rValid(b) || !rValid(c) || !rValid(sn)) { rMsg.className = "errors"; rMsg.textContent = "That month does not have that many days."; return; }
      rSave.disabled = true; rMsg.className = "hint"; rMsg.textContent = "Saving…";
      devApi("save_settings", { renewalStart: a, renewalEnd: b, autoRenewDate: c, renewalSnapshot: sn, renewalYears: ys }).then(function (j) {
        rSave.disabled = false;
        if (j && j.ok) {
          if (j.settings) state.settings = { renewalStart: j.settings.renewalStart, renewalEnd: j.settings.renewalEnd, autoRenewDate: j.settings.autoRenewDate || "10-01", renewalSnapshot: j.settings.renewalSnapshot || "02-01", renewalYears: yearsOf(j.settings) };
          rMsg.className = "success"; rMsg.textContent = j.message || "Saved."; rPreview();
        } else { rMsg.className = "errors"; rMsg.textContent = (j && j.error) || "Could not save."; if (j && j.httpStatus === 403) { state.dev.unlocked = false; renderViews(); } }
      }).catch(function () { rSave.disabled = false; rMsg.className = "errors"; rMsg.textContent = "Could not reach the server. Nothing was changed."; });
    });
    adminSec.renewal = makeCollapsible(rForm, "dev:renewal");
    rPreview();

    // Import members (moved here from its own tab): file -> preview -> confirm, plus the import history.
    adminSec.importMembers = buildImportView();

    // Recovery email: how "Forgot password" links are delivered, with a safe way to test it.
    var mail = state.dev.mail || {};
    var mailBox = el("div", { class: "panel pw-form" }, [el("h3", { text: "Recovery email" }),
      el("div", { class: "hint", text: "The Forgot password pages (on the login page and the Admin unlock form) email a link, valid 24 hours, to the club's admin address; the new password is chosen on the page it opens. The mail-server login ($SMTP_* — the same mailbox settings as the Car Show app) lives in secrets.php on the server and is never typed into a web page." }),
      el("div", { text: "Recovery mailbox: " + (mail.to || "—") }),
      el("div", { text: "Mail server (SMTP): " + (mail.smtp ? "configured" : "not set up — reset links cannot be sent yet") })]);
    var mailMsg = el("div", { class: "hint", role: "status" });
    var testBtn = el("button", { class: "btn primary", type: "button" }, ["Send test email"]);
    testBtn.addEventListener("click", function () {
      testBtn.disabled = true; mailMsg.className = "hint"; mailMsg.textContent = "Sending…";
      devApi("test_email").then(function (j) {
        testBtn.disabled = false;
        if (j && j.ok) { mailMsg.className = "success"; mailMsg.textContent = j.message || "Sent."; }
        else { mailMsg.className = "errors"; mailMsg.textContent = (j && j.error) || "Could not send."; }
      }).catch(function () { testBtn.disabled = false; mailMsg.className = "errors"; mailMsg.textContent = "Could not reach the server."; });
    });
    mailBox.appendChild(el("div", { class: "toolbar" }, [testBtn]));
    mailBox.appendChild(mailMsg);
    adminSec.mail = makeCollapsible(mailBox, "dev:mail");

    // Daily sync: a token for the scheduled task on the club's computer, plus the last run's result.
    var sy = state.dev.sync || state.sync || {};
    var syBox = el("div", { class: "panel pw-form wide" }, [el("h3", { text: "Data Import" }),
      el("div", { class: "hint", text: "A task on the club's computer exports the ClubExpress Additional Member Data report on the schedule set below and sends it here. Sync now asks it to run on its next check (about every 5 minutes). It signs in with a sync token, not a password; the server keeps only the token's hash." }),
      el("div", { text: "Token: " + (sy.tokenSet ? "created " + fmtDateTime(sy.tokenCreatedAt) : "none (automatic data import is off)") }),
      el("div", { text: "Last run: " + (sy.lastRunAt ? fmtDateTime(sy.lastRunAt) + " — " + (sy.ok ? "ok" : "FAILED") + (sy.message ? " (" + sy.message + ")" : "") : "never") })]);
    var syMsg = el("div", { class: "hint", role: "status" });
    // Manual sync: only records a request; the club computer's poll task (every ~5 minutes) picks it up.
    var pending = !!sy.requestedAt;
    if (pending) syBox.appendChild(el("div", { class: "hint", role: "status", text: (sy.claimedAt ? "Sync running on the club computer (started " + fmtDateTime(sy.claimedAt) + ")" : "Sync requested " + fmtDateTime(sy.requestedAt) + " — waiting for the club computer to pick it up (it checks about every 5 minutes)") + ". This updates by itself." }));
    // While a request is waiting or running, re-check every 15 seconds so the result shows without reopening the page.
    if (pending) setTimeout(function () {
      if (state.tab !== "developer" || !state.dev.unlocked) return;
      devApi("status").then(function (j) { applyDev(j); }).catch(function () { /* try again at the next render */ });
    }, 15000);
    var now = el("button", { class: "btn primary", type: "button" }, ["Sync now"]);
    if (!sy.tokenSet || pending) now.disabled = true;
    now.addEventListener("click", function () {
      now.disabled = true;
      devApi("sync_request").then(function (j) {
        if (j && j.ok) { applyDev(j, true); syMsg.className = "success"; syMsg.textContent = j.message; }
        else { now.disabled = false; syMsg.className = "errors"; syMsg.textContent = (j && j.error) || "Could not request a sync."; }
      }).catch(function () { now.disabled = false; syMsg.className = "errors"; syMsg.textContent = "Could not reach the server. Nothing was changed."; });
    });
    if (state.dev.newToken) {
      var tokInput = el("input", { type: "text", readonly: "readonly", value: state.dev.newToken, "aria-label": "New sync token", style: "width:100%;font-family:monospace" });
      tokInput.addEventListener("focus", function () { tokInput.select(); });
      var copy = el("button", { class: "btn", type: "button" }, ["Copy"]);
      copy.addEventListener("click", function () { try { navigator.clipboard.writeText(state.dev.newToken); copy.textContent = "Copied"; } catch (e) { tokInput.select(); } });
      syBox.appendChild(el("div", { class: "success" }, ["New token — copy it now; it is shown only once and the old token no longer works."]));
      syBox.appendChild(tokInput);
      syBox.appendChild(el("div", { class: "toolbar" }, [copy]));
      syBox.appendChild(el("div", { class: "hint", text: "On the club's computer, run:  powershell -ExecutionPolicy Bypass -File Z:\\Backup\\websites\\MembershipManager\\App\\sync\\set-token.ps1  and paste the token when asked." }));
    }
    var gen = el("button", { class: "btn primary", type: "button" }, [sy.tokenSet ? "Replace sync token" : "Create sync token"]);
    gen.addEventListener("click", function () {
      if (sy.tokenSet && !window.confirm("Replace the sync token? The automatic data import stops working until the new token is installed on the club's computer.")) return;
      gen.disabled = true;
      devApi("sync_token_generate").then(function (j) {
        gen.disabled = false;
        if (j && j.ok) { state.dev.newToken = j.token; applyDev(j, true); }
        else { syMsg.className = "errors"; syMsg.textContent = (j && j.error) || "Could not create the token."; }
      }).catch(function () { gen.disabled = false; syMsg.className = "errors"; syMsg.textContent = "Could not reach the server. Nothing was changed."; });
    });
    var btns = [now, gen];
    if (sy.tokenSet) {
      var rev = el("button", { class: "btn", type: "button" }, ["Revoke token (turn the sync off)"]);
      rev.addEventListener("click", function () {
        if (!window.confirm("Revoke the sync token? The automatic data import will stop until a new token is created.")) return;
        devApi("sync_token_revoke").then(function (j) {
          if (j && j.ok) { state.dev.newToken = null; applyDev(j, true); }
          else { syMsg.className = "errors"; syMsg.textContent = (j && j.error) || "Could not revoke the token."; }
        });
      });
      btns.push(rev);
    }
    syBox.appendChild(el("div", { class: "toolbar" }, btns));
    syBox.appendChild(syMsg);

    // Import schedule (Eastern time): on/off, daily at a time or hourly, optional start and end dates (blank end = forever).
    // The club computer's poll task starts a run when the schedule says one is due.
    var sc = sy.schedule || { enabled: true, frequency: "daily", time: "06:30", start: "", end: "" };
    var tOn = el("input", { type: "checkbox", "aria-label": "Scheduled import enabled" });
    tOn.checked = !!sc.enabled;
    var tFreq = el("select", { "aria-label": "Import frequency" }, [el("option", { value: "daily", text: "Daily at" }), el("option", { value: "hourly", text: "Hourly" })]);
    tFreq.value = sc.frequency === "hourly" ? "hourly" : "daily";
    var tInput = el("input", { type: "time", value: sc.time || "06:30", "aria-label": "Data import time" });
    var tStart = el("input", { type: "date", value: sc.start || "", "aria-label": "Schedule start date (optional)" });
    var tEnd = el("input", { type: "date", value: sc.end || "", "aria-label": "Schedule end date (optional)" });
    var tSave = el("button", { class: "btn", type: "button" }, ["Save schedule"]);
    var tMsg = el("div", { class: "hint", role: "status" });
    function tSync() { tInput.style.display = tFreq.value === "daily" ? "" : "none"; }
    tFreq.addEventListener("change", tSync); tSync();
    tSave.addEventListener("click", function () {
      if (tFreq.value === "daily" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(tInput.value)) { tMsg.className = "errors"; tMsg.textContent = "Choose a time of day."; return; }
      if (tStart.value && tEnd.value && tEnd.value < tStart.value) { tMsg.className = "errors"; tMsg.textContent = "The end date must be on or after the start date."; return; }
      tSave.disabled = true; tMsg.className = "hint"; tMsg.textContent = "Saving…";
      var payload = { syncEnabled: tOn.checked, syncFrequency: tFreq.value, syncStart: tStart.value || "", syncEnd: tEnd.value || "" };
      if (/^([01]\d|2[0-3]):[0-5]\d$/.test(tInput.value)) payload.syncTime = tInput.value;
      devApi("save_settings", payload).then(function (j) {
        tSave.disabled = false;
        if (j && j.ok) { applyDev(j, true); tMsg.className = "success"; tMsg.textContent = j.message || "Saved."; }
        else { tMsg.className = "errors"; tMsg.textContent = (j && j.error) || "Could not save."; }
      }).catch(function () { tSave.disabled = false; tMsg.className = "errors"; tMsg.textContent = "Could not reach the server. Nothing was changed."; });
    });
    syBox.appendChild(el("h4", { text: "Import schedule" }));
    syBox.appendChild(el("label", { class: "toolbar" }, [tOn, el("strong", { text: "Scheduled import on" }), el("span", { class: "hint", text: sc.enabled ? "" : "— off: only Sync now runs an import" })]));
    syBox.appendChild(el("div", { class: "toolbar" }, [tFreq, tInput, el("span", { class: "hint", text: "Eastern time" })]));
    syBox.appendChild(el("div", { class: "toolbar" }, [el("span", { text: "Start date" }), tStart, el("span", { text: "End date" }), tEnd, el("span", { class: "hint", text: "both optional; no end date means forever" })]));
    syBox.appendChild(el("div", { class: "toolbar" }, [tSave]));
    syBox.appendChild(tMsg);

    // Every sync run, newest first.
    var slog = state.dev.syncLog || [];
    syBox.appendChild(el("h4", { text: "Sync log" }));
    if (!slog.length) syBox.appendChild(el("div", { class: "hint", text: "No imports logged yet." }));
    else {
      var how = { manual: "Sync now", scheduled: "Scheduled", browser: "Upload", direct: "Run on the computer" };
      syBox.appendChild(el("div", { class: "tablewrap" }, [tkEnhanceTable(runsTable(el("table", { class: "grid static" }, [
        el("thead", {}, [el("tr", {}, ["When", "How", "Result", "Details", "How to correct", ""].map(function (h) { return el("th", { text: h }); }))]),
        el("tbody", {}, slog.map(function (e) {
          return el("tr", {}, [fmtDateTime(e.at), how[e.trigger] || e.trigger || "", e.ok ? "OK" : "FAILED", e.message || "", L.jobFix(e.ok, e.message)].map(function (c) { return el("td", { text: String(c) }); }).concat([deleteRunCell("sync", e)]));
        }))
      ])), "syncLog")]));
    }
    syBox.appendChild(resultEmailBox("sync"));
    adminSec.sync = makeCollapsible(syBox, "dev:sync");

    // Run on another PC: the sync and the two scheduled emails need one Windows PC; this downloads its install and
    // remove files (a web page cannot change a PC itself, so each is run there by hand).
    var pcBox = el("div", { class: "panel" });
    pcBox.appendChild(el("h3", { text: "Run on another PC" }));
    pcBox.appendChild(el("div", { class: "hint", text: "The member sync, the Dashboard and Membership emails and the insurance waivers job run on one Windows 10 or 11 PC. Use these files to install them on a PC or remove them from one. Claude is not needed." }));
    var pcMsg = el("div", { class: "hint", role: "status" });
    function pcButton(label, which, cls) {
      var btn = el("button", { class: cls, type: "button" }, [label]);
      btn.addEventListener("click", function () {
        btn.disabled = true; pcMsg.className = "hint"; pcMsg.textContent = "Preparing…";
        devApi("pc_setup", { which: which }).then(function (j) {
          btn.disabled = false;
          if (!j || !j.ok) { pcMsg.className = "errors"; pcMsg.textContent = (j && j.error) || "Could not get the file."; return; }
          var a = el("a", { href: URL.createObjectURL(new Blob([j.content], { type: "application/octet-stream" })), download: j.filename });
          document.body.appendChild(a); a.click();
          setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
          pcMsg.className = "success"; pcMsg.textContent = "Downloaded " + j.filename + ". Double-click it on the PC it is for.";
        }).catch(function () { btn.disabled = false; pcMsg.className = "errors"; pcMsg.textContent = "Could not reach the server."; });
      });
      return btn;
    }
    function pcSteps(steps) { return el("ol", {}, steps.map(function (t) { return el("li", { text: t }); })); }
    pcBox.appendChild(el("h4", { text: "Install" }));
    pcBox.appendChild(pcSteps([
      "Under Daily sync, press Replace sync token and copy it. This stops the old PC from working with the website.",
      "On the new PC, sign in to Windows as the person who will stay signed in, open this page, and download the install file.",
      "Double-click Setup-ETCC-PC.cmd (not as administrator). If Windows warns about it, choose More info, then Run anyway.",
      "It installs Node.js and Google Chrome if missing, copies the sync files, asks for the token, has you sign into ClubExpress (tick Remember Me), and creates the scheduled task.",
      "Keep that PC on, awake (set sleep to Never) and signed in. A locked screen is fine.",
      "Press Sync now under Daily sync and check the sync log after about 5 minutes."
    ]));
    pcBox.appendChild(el("div", { class: "toolbar" }, [pcButton("Download install file", "install", "btn primary")]));
    pcBox.appendChild(el("h4", { text: "Uninstall" }));
    pcBox.appendChild(pcSteps([
      "Do this on the old PC, after the new one has synced successfully.",
      "Download the uninstall file there and double-click Remove-ETCC-PC.cmd. It asks before changing anything.",
      "It removes the scheduled task and, if you answer yes, the saved sync token. No files are deleted."
    ]));
    pcBox.appendChild(el("div", { class: "toolbar" }, [pcButton("Download uninstall file", "remove", "btn")]));
    pcBox.appendChild(pcMsg);
    pcBox.appendChild(el("div", { class: "hint", text: "Neither file contains passwords, a token or member data. An installed PC keeps its own copy of the sync files, so after the sync or email code changes, run a fresh install file there. Exported reports are saved under AppData\\Local\\ETCC\\MembershipManager\\exports." }));
    adminSec.newPc = makeCollapsible(pcBox, "dev:new-pc");

    // Member access links: a named, revocable "?access=TOKEN" link that signs someone straight in at the normal
    // (non-Developer) level, for a member already identified elsewhere (e.g. logged into the club's ClubExpress
    // site) -- without sharing the site password. Only the token's hash is kept; create it, copy it once, revoke
    // it any time.
    // One "Access Control" card: the permissions lists, each member's sign-in link shown on their own row.
    var acBox = el("div", { class: "panel pw-form wide xwide" }, [el("h3", { text: "Access Control" }),
      el("div", { class: "hint", text: "Who is approved for each permission, and each approved member's sign-in link." })]);
    // The public form members use to ask for a sign-in link: open it, or copy its address to put on a website.
    var formUrl = "get-access.php";
    try { formUrl = new URL("get-access.php", window.location.href).href; } catch (e) { /* keep the relative address */ }
    var formView = el("a", { class: "btn", href: formUrl, target: "_blank", rel: "noopener", style: "text-decoration:none" }, ["View the request form"]);
    var formCopy = el("button", { class: "btn", type: "button" }, ["Copy form link"]);
    formCopy.addEventListener("click", function () { try { navigator.clipboard.writeText(formUrl); formCopy.textContent = "Copied"; setTimeout(function () { formCopy.textContent = "Copy form link"; }, 1500); } catch (e) { window.prompt("Copy this address:", formUrl); } });
    acBox.appendChild(el("div", { class: "toolbar" }, [el("strong", { text: "Access request form:" }), formView, formCopy,
      el("span", { class: "hint", text: formUrl })]));
    if (state.dev.newLink) {
      // The one-time display of a link made with "Create link" (only its hash is stored, so it cannot be shown again).
      var nl = state.dev.newLink;
      var doneBtn = el("button", { class: "btn", type: "button" }, ["Done"]);
      doneBtn.addEventListener("click", function () { state.dev.newLink = null; renderViews(); });
      acBox.appendChild(el("div", { class: "success", text: "Link created for " + nl.label + " — copy it now; it will not be shown again." }));
      // One address per website the link opens (an All Websites link has four).
      var linkRows = nl.urls && Object.keys(nl.urls).length ? Object.keys(nl.urls).map(function (k) { return [k, nl.urls[k]]; }) : [["", nl.url]];
      linkRows.forEach(function (row, i) {
        var urlInput = el("input", { type: "text", readonly: "readonly", value: row[1], "aria-label": "New access link" + (row[0] ? " for " + row[0] : ""), style: "width:100%;font-family:monospace" });
        urlInput.addEventListener("focus", function () { urlInput.select(); });
        var copy = el("button", { class: "btn", type: "button" }, ["Copy"]);
        copy.addEventListener("click", function () { try { navigator.clipboard.writeText(row[1]); copy.textContent = "Copied"; } catch (e) { urlInput.select(); } });
        var parts = (row[0] ? [el("strong", { text: row[0] + ":", style: "min-width:230px" })] : []).concat([urlInput, copy]);
        if (i === linkRows.length - 1) parts.push(doneBtn);
        acBox.appendChild(el("div", { class: "toolbar" }, parts));
      });
    }

    // Permissions: a general, extensible list of grantable capabilities (today just "Website login"). Each has
    // its own roster checklist -- checking someone approves them for that permission only, by member number;
    // unchecking revokes it (and any sign-in link it issued) immediately. See the Member Permission Workflow.
    var perms = state.dev.permissions || [];
    var pmBox = el("div", { class: "permission-section" }, [el("h4", { text: "Permissions" }),
      el("div", { class: "hint", text: "Who is approved for each permission, tracked by member number so it survives an email change on the next import. Each row also shows that member's sign-in link. Add a permission below, or rename or delete one; website login is built in." })]);
    function savePerm(key, label, btn) {
      btn.disabled = true;
      devApi("permission_save", { permission: key, label: label }).then(function (j) {
        btn.disabled = false;
        if (j && j.ok) applyDev(j, true); else window.alert((j && j.error) || "Could not save that change.");
      }).catch(function () { btn.disabled = false; window.alert("Could not reach the server. Nothing was changed."); });
    }
    var newPerm = el("input", { type: "text", placeholder: "New permission name, e.g. Car show manager", "aria-label": "New permission name", maxlength: "60", style: "width:100%;max-width:360px" });
    var addPermBtn = el("button", { class: "btn primary", type: "button" }, ["Add permission"]);
    addPermBtn.addEventListener("click", function () { if (newPerm.value.trim()) savePerm(null, newPerm.value, addPermBtn); });
    pmBox.appendChild(el("div", { class: "toolbar" }, [newPerm, addPermBtn]));
    perms.forEach(function (perm) {
      var renameBtn = el("button", { class: "btn", type: "button" }, ["Rename"]);
      renameBtn.addEventListener("click", function () {
        var n = window.prompt("New name for this permission:", perm.label);
        if (n !== null && n.trim() && n.trim() !== perm.label) savePerm(perm.key, n, renameBtn);
      });
      var headBtns = [renameBtn];
      if (!perm.builtin) {
        var delBtn = el("button", { class: "btn", type: "button" }, ["Delete"]);
        delBtn.addEventListener("click", function () {
          if (!window.confirm("Delete the permission \"" + perm.label + "\"? Its approved list is removed and every sign-in link it issued stops working. This cannot be undone.")) return;
          delBtn.disabled = true;
          devApi("permission_delete", { permission: perm.key }).then(function (j) {
            delBtn.disabled = false;
            if (j && j.ok) applyDev(j, true); else window.alert((j && j.error) || "Could not delete it.");
          }).catch(function () { delBtn.disabled = false; window.alert("Could not reach the server. Nothing was changed."); });
        });
        headBtns.push(delBtn);
      }
      var sec = el("div", { class: "permission-section" }, [el("h4", { text: "Permission: " + perm.label }), el("div", { class: "toolbar" }, headBtns)]);
      var approvedByNumber = {};
      perm.approved.forEach(function (r) { if (!r.revoked) approvedByNumber[r.memberNumber] = r; });

      function setApproved(m, approved, afterBtn) {
        afterBtn.disabled = true;
        devApi("permission_set", { permission: perm.key, memberNumber: m.memberNumber, approved: approved }).then(function (j) {
          afterBtn.disabled = false;
          if (j && j.ok) applyDev(j, true); else window.alert((j && j.error) || "Could not save that change.");
        }).catch(function () { afterBtn.disabled = false; window.alert("Could not reach the server. Nothing was changed."); });
      }

      if (!perm.approved.length) sec.appendChild(el("div", { class: "hint", text: "Nobody is approved yet." }));
      else sec.appendChild(el("div", { class: "tablewrap" }, [tkEnhanceTable(el("table", { class: "grid static" }, [
        el("thead", {}, [el("tr", {}, ["Name", "Email", "Member #", "Approved", "Link created", "Last used", "Uses", "Link status", "Link revoked", ""].map(function (h) { return el("th", { text: h }); }))]),
        el("tbody", {}, perm.approved.map(function (r) {
          // This member's sign-in link(s) for this permission, rolled up into one row.
          var mine = (state.dev.accessLinks || []).filter(function (l) { return String(l.memberNumber) === String(r.memberNumber) && l.permission === perm.key; });
          var created = null, lastUsed = null, uses = 0, active = false, linkRevoked = null;
          mine.forEach(function (l) {
            if (!created || l.createdAt > created) created = l.createdAt;
            if (l.lastUsedAt && (!lastUsed || l.lastUsedAt > lastUsed)) lastUsed = l.lastUsedAt;
            uses += l.useCount || 0;
            if (!l.revoked) active = true;
            else if (l.revokedAt && (!linkRevoked || l.revokedAt > linkRevoked)) linkRevoked = l.revokedAt;
          });
          if (r.revoked && !linkRevoked) linkRevoked = r.revokedAt || null; // links go with the access
          var status = r.revoked ? "Revoked" : !mine.length ? "No link" : active ? "Active" : "Revoked";
          function linkCall(action, payload, btn, doneText) {
            btn.disabled = true;
            devApi(action, payload).then(function (j) {
              btn.disabled = false;
              if (j && j.ok) { if (doneText) window.alert(j.message || doneText); applyDev(j, false); } else window.alert((j && j.error) || "That did not work.");
            }).catch(function () { btn.disabled = false; window.alert("Could not reach the server. Nothing was changed."); });
          }
          var ident = { memberNumber: r.memberNumber, permission: perm.key };
          var createBtn = el("button", { class: "btn", type: "button", title: "Make a new link and show it here to copy" }, ["Create link"]);
          createBtn.addEventListener("click", function () {
            createBtn.disabled = true;
            devApi("access_create", ident).then(function (j) {
              createBtn.disabled = false;
              if (j && j.ok) { state.dev.newLink = { url: j.accessUrl, urls: j.accessUrls, label: j.accessLabel }; applyDev(j, false); window.scrollTo(0, 0); }
              else window.alert((j && j.error) || "Could not create the link.");
            }).catch(function () { createBtn.disabled = false; window.alert("Could not reach the server. Nothing was changed."); });
          });
          var mailBtn = el("button", { class: "btn", type: "button", title: "Make a new link and email it to this member" }, ["Email link"]);
          mailBtn.addEventListener("click", function () {
            if (!window.confirm("Email " + r.name + " a new sign-in link? (Any current link keeps working unless you revoke it.)")) return;
            linkCall("access_resend", ident, mailBtn, "Sent.");
          });
          var btns = r.revoked ? [] : [createBtn, mailBtn];
          if (r.revoked) {
            var againBtn = el("button", { class: "btn", type: "button" }, ["Approve again"]);
            againBtn.addEventListener("click", function () { setApproved(r, true, againBtn); });
            btns.push(againBtn);
          } else {
            var rmBtn = el("button", { class: "btn", type: "button" }, ["Revoke"]);
            rmBtn.addEventListener("click", function () {
              if (!window.confirm("Revoke " + r.name + "'s access to " + perm.label + "? Their sign-in link stops working immediately. They stay in this list marked Revoked.")) return;
              setApproved(r, false, rmBtn);
            });
            btns.push(rmBtn);
          }
          var delEntryBtn = el("button", { class: "btn", type: "button" }, ["Delete"]);
          delEntryBtn.addEventListener("click", function () {
            if (!window.confirm("Delete " + r.name + " from " + perm.label + "? Their access and sign-in link are removed and the entry disappears from this list. This cannot be undone.")) return;
            linkCall("permission_member_delete", { permission: perm.key, memberNumber: r.memberNumber }, delEntryBtn);
          });
          btns.push(delEntryBtn);
          var cellsText = [r.name, r.email, r.memberNumber, fmtDateTime(r.addedAt), created ? fmtDateTime(created) : "", lastUsed ? fmtDateTime(lastUsed) : (mine.length ? "never" : ""), mine.length ? String(uses) : "", status, status === "Revoked" && linkRevoked ? fmtDateTime(linkRevoked) : ""];
          var tds = cellsText.map(function (c) { return el("td", { text: String(c) }); });
          var actions = el("td", { class: "actions-cell" }, []);
          btns.forEach(function (b, i) { if (i) actions.appendChild(document.createTextNode(" ")); actions.appendChild(b); });
          return el("tr", {}, tds.concat([actions]));
        }))
      ]), "perm-" + perm.key + "-approved")]));

      var search = el("input", { type: "search", placeholder: "Search the roster by name or member #…", "aria-label": "Search roster for " + perm.label, style: "width:100%;max-width:360px" });
      var results = el("div", { class: "tablewrap" });
      function renderResults() {
        var q = search.value.trim().toLowerCase();
        results.innerHTML = "";
        if (!q) return;
        var matches = (state.members || []).filter(function (m) {
          return !approvedByNumber[m.memberNumber] && (
            (L.fullName(m) || "").toLowerCase().indexOf(q) !== -1 || String(m.memberNumber || "").toLowerCase().indexOf(q) !== -1
          );
        }).slice(0, 15);
        if (!matches.length) { results.appendChild(el("div", { class: "hint", text: "No match (or already approved)." })); return; }
        results.appendChild(el("table", { class: "grid static" }, [
          el("tbody", {}, matches.map(function (m) {
            var addBtn = el("button", { class: "btn primary", type: "button" }, ["Approve"]);
            addBtn.addEventListener("click", function () { setApproved(m, true, addBtn); });
            return el("tr", {}, [el("td", { text: L.fullName(m) || "" }), el("td", { text: m.email || "" }), el("td", { text: String(m.memberNumber || "") }), el("td", {}, [addBtn])]);
          }))
        ]));
      }
      search.addEventListener("input", renderResults);
      sec.appendChild(el("div", { class: "toolbar" }, [search]));
      sec.appendChild(results);
      pmBox.appendChild(sec);
    });
    // Website access history: every sign-in this site can see (newest first).
    var logRows = state.dev.accessLog || [];
    var logBox = el("div", { style: "margin-top:14px" });
    logBox.appendChild(el("h3", { text: "Website access history" }));
    logBox.appendChild(el("div", { class: "hint", text: "Each time a link is requested on the request form, created, emailed, revoked or deleted, and each sign-in to the Membership Manager or personal-link sign-in to Car Show, SAM and Vette Fest, with the time, the website and who. The same person on the same site is listed once per 30 minutes. Sign-ins to the other sites with their shared password are not visible here. The latest 2000 are kept." }));
    if (!logRows.length) logBox.appendChild(el("div", { class: "hint", text: "No sign-ins recorded yet." }));
    else logBox.appendChild(el("div", { class: "tablewrap", style: "max-height:420px;overflow:auto" }, [tkEnhanceTable(el("table", { class: "grid static" }, [
      el("thead", {}, [el("tr", {}, ["When", "Website", "Who", "Event", "How"].map(function (h) { return el("th", { text: h }); }))]),
      el("tbody", {}, logRows.map(function (r) { return el("tr", {}, [fmtDateTime(r.at), r.siteName || r.site, r.who, r.event || "Link used", r.how].map(function (c) { return el("td", { text: c || "" }); })); }))
    ]), "access-history")]));
    acBox.appendChild(logBox);
    acBox.appendChild(pmBox);
    adminSec.access = makeCollapsible(acBox, "dev:access-control");

    // Reeder Rewards: members who opted in, plus the email Reeder Chevrolet gets when one of them signs in
    // through their own access link / remembered browser (a shared-password sign-in does not say who it was).
    var rw = state.dev.reeder || { members: [], settings: { toEmail: "", subject: "", body: "" }, fields: {} };
    var rwBox = el("div", { class: "panel pw-form wide xwide" }, [el("h3", { text: "Reeder Rewards" }),
      el("div", { class: "hint", text: "Members who opted in. When one signs in with their own access link or remembered browser, Reeder Chevrolet is emailed (at most once per member every 12 hours). A sign-in with the shared website password does not identify anyone, so it sends nothing." })]);
    var rwMsg = el("div", { class: "hint", role: "status" });
    function rwSay(cls, text) { rwMsg.className = cls; rwMsg.textContent = text; }
    function rwCall(action, payload, btn, doneText) {
      if (btn) btn.disabled = true;
      rwSay("hint", "Working…");
      devApi(action, payload).then(function (j) {
        if (btn) btn.disabled = false;
        if (j && j.ok) { state.dev.rwNote = doneText || j.message || ""; applyDev(j, false); }
        else rwSay("errors", (j && j.error) || "Could not save that change.");
      }).catch(function () { if (btn) btn.disabled = false; rwSay("errors", "Could not reach the server. Nothing was changed."); });
    }
    if (state.dev.rwNote) { rwSay("success", state.dev.rwNote); state.dev.rwNote = ""; }

    var rwTo = el("input", { type: "email", value: rw.settings.toEmail || "", placeholder: "Email address to send to (e.g. rewards@reederchevy.com)", "aria-label": "Reeder email address", maxlength: "200", style: "width:100%;max-width:460px" });
    var rwSubject = el("input", { type: "text", value: rw.settings.subject || "", "aria-label": "Email subject", maxlength: "200", style: "width:100%" });
    var rwBody = el("textarea", { "aria-label": "Email body template", rows: "12", maxlength: "5000", style: "width:100%;font-family:inherit;font-size:14px;padding:8px 10px;border:1px solid #e3e6ea;border-radius:7px" });
    rwBody.value = rw.settings.body || "";
    var rwDay = el("input", { type: "number", min: "1", max: "28", step: "1", placeholder: "Off", "aria-label": "Day of the month to send to Reeder automatically (1-28, blank for off)", style: "width:90px" });
    rwDay.value = rw.settings.scheduleDay ? String(rw.settings.scheduleDay) : "";
    var rwSave = el("button", { class: "btn primary", type: "button" }, ["Save email settings"]);
    rwSave.addEventListener("click", function () { rwCall("reeder_settings_save", { toEmail: rwTo.value, subject: rwSubject.value, body: rwBody.value }, rwSave, "Reeder email settings saved."); });
    function rwPending(r) { return !!r.statusChangedAt && (!r.lastNotifiedAt || new Date(r.statusChangedAt) > new Date(r.lastNotifiedAt)); }
    var rwSend = el("button", { class: "btn", type: "button" }, ["Send email to Reeder"]);
    rwSend.addEventListener("click", function () {
      var n = rw.members.filter(rwPending).length + (rw.queuedRemovals || []).length;
      if (!rw.settings.toEmail) { rwSay("errors", "Enter the Reeder email address and save it first."); return; }
      if (!n) { rwSay("errors", "No status changes are waiting to be reported to Reeder."); return; }
      if (!window.confirm("Send " + n + " member" + (n === 1 ? "" : "s") + " (opted in or out) to " + rw.settings.toEmail + "? They are then marked as reported and not sent again.")) return;
      rwCall("reeder_send", {}, rwSend, "");
    });
    var rwTest = el("button", { class: "btn", type: "button" }, ["Send test to me"]);
    rwTest.addEventListener("click", function () { rwCall("reeder_test", {}, rwTest, "Test email sent to the admin mailbox (not to Reeder). Save first if you just changed the template."); });
    rwBox.appendChild(el("h4", { text: "Email to Reeder Chevrolet" }));
    rwBox.appendChild(el("label", { class: "ctl stack" }, ["Send to", rwTo]));
    rwBox.appendChild(el("label", { class: "ctl stack" }, ["Subject", rwSubject]));
    rwBox.appendChild(el("label", { class: "ctl stack" }, ["Message template", rwBody]));
    var rwSched = el("button", { class: "btn primary", type: "button" }, ["Save schedule"]);
    rwSched.addEventListener("click", function () { rwCall("reeder_schedule_save", { scheduleDay: Number(rwDay.value) || 0 }, rwSched, "Schedule saved."); });
    rwBox.appendChild(el("label", { class: "ctl stack" }, ["Send to Reeder automatically on day of the month (1-28, blank = off)", el("div", { style: "display:flex;gap:8px;align-items:center" }, [rwDay, rwSched])]));
    (function () {
      var day = Number(rw.settings.scheduleDay) || 0, note;
      function ord(n) { var v = n % 100; return n + (v >= 11 && v <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th")); }
      if (!day) note = "Automatic monthly email: off.";
      else if (!rw.settings.toEmail) note = "Automatic monthly email is set for the " + ord(day) + " of each month, but no Reeder email address is saved, so nothing will be sent.";
      else {
        var now = new Date(), ym = now.getFullYear() + "-" + ("0" + (now.getMonth() + 1)).slice(-2);
        var sentThisMonth = rw.settings.lastScheduledMonth === ym, next;
        if (!sentThisMonth && now.getDate() >= day) next = "the next time the cron job runs (it is due now)";
        else {
          var d = new Date(now.getFullYear(), now.getMonth() + (sentThisMonth || now.getDate() > day ? 1 : 0), day);
          next = d.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" }) + " (the cron job's run that day)";
        }
        note = "Automatic monthly email: on the " + ord(day) + " of each month. Next send: " + next + ".";
      }
      rwBox.appendChild(el("div", { class: "hint", style: "font-weight:600" }, [note]));
    })();
    var lsr = rw.settings.lastScheduledRun;
    rwBox.appendChild(el("div", { class: "hint", text: "When a day is chosen, the email goes out once a month on that day, listing the changes Reeder has not been told about. Press Save schedule to apply. Without a cron job (steps below) it goes out the first time anyone opens the site on or after that day." +
      (lsr && lsr.at ? " Last automatic run: " + fmtDateTime(lsr.at) + (lsr.error ? " - failed (" + lsr.error + "), retrying hourly." : " - " + lsr.sent + " member" + (lsr.sent === 1 ? "" : "s") + " reported.") : "") }));
    if (rw.cronCommand) {
      var cronIn = el("input", { type: "text", readonly: "readonly", value: rw.cronCommand, "aria-label": "Cron command", style: "width:100%;max-width:640px;font-family:monospace;font-size:13px" });
      var cronCopy = el("button", { class: "btn", type: "button" }, ["Copy"]);
      cronCopy.addEventListener("click", function () {
        function done() { cronCopy.textContent = "Copied"; setTimeout(function () { cronCopy.textContent = "Copy"; }, 1500); }
        cronIn.select();
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(rw.cronCommand).then(done, function () { document.execCommand("copy"); done(); });
        else { document.execCommand("copy"); done(); }
      });
      rwBox.appendChild(el("label", { class: "ctl stack" }, ["Cron command (run once a day)", el("div", { style: "display:flex;gap:8px;align-items:center" }, [cronIn, cronCopy])]));
      var cronSteps = ["Enter the day of the month above and press Save schedule.",
        "Press Copy next to the cron command.",
        "Sign in to Hostinger hPanel, open Websites, then Manage for etccapps.com.",
        "Go to Advanced, then Cron Jobs.",
        "Add a new cron job: paste the command into the command box (choose the Custom type if asked), and set how often it runs to once a day (any time, for example early morning).",
        "Save it. The job now runs every day but only sends on or after the chosen day, once per month.",
        "On the chosen day, come back here: the Last automatic run line shows when it ran and how many members were reported."];
      rwBox.appendChild(el("div", { class: "hint" }, [el("b", { text: "Setting up the cron job" }), el("ol", { style: "margin:6px 0 0 18px;padding:0" }, cronSteps.map(function (t) { return el("li", { text: t }); })),
        "The wording in hPanel may differ slightly from the steps above."]));
    }
    // History: every run of the cron job (including days when nothing was due) and any send a site visit triggered.
    var runs = rw.runHistory || [];
    var statusText = { sent: "Sent", nothing: "Nothing to report", failed: "Failed", not_due: "Not due", already_done: "Already sent this month", retry_wait: "Waiting to retry", off: "Off" };
    rwBox.appendChild(el("h4", { text: "Automatic send history" }));
    if (!runs.length) rwBox.appendChild(el("div", { class: "hint", text: "No automatic runs yet. Each time the cron job runs, a row is added here." }));
    else rwBox.appendChild(el("div", { class: "tablewrap" }, [tkEnhanceTable(runsTable(el("table", { class: "grid static" }, [
      el("thead", {}, [el("tr", {}, ["Ran at", "Run by", "Result", "Members reported", "Details", "How to correct", "Email", ""].map(function (h) { return el("th", { text: h }); }))]),
      el("tbody", {}, runs.map(function (r) {
        var mailLink = "";
        if (r.emailId) {
          mailLink = el("button", { class: "btn", type: "button" }, ["View email"]);
          mailLink.addEventListener("click", function () {
            mailLink.disabled = true;
            devApi("email_log_get", { id: r.emailId }).then(function (j) {
              mailLink.disabled = false;
              if (j && j.ok) showEmail(j.email); else window.alert((j && j.error) || "That email is no longer in the Email log.");
            }).catch(function () { mailLink.disabled = false; window.alert("Could not reach the server."); });
          });
        }
        return el("tr", {}, [fmtDateTime(r.at), r.source === "cron" ? "Cron job" : "Site visit", statusText[r.status] || r.status, r.sent ? String(r.sent) : "", r.note || "", L.jobFix(r.status !== "failed", r.note)]
          .map(function (c) { return el("td", { text: String(c) }); }).concat([el("td", {}, [mailLink]), deleteRunCell("reeder", r)]));
      }))
    ])), "reeder-runs")]));
    rwBox.appendChild(el("div", { class: "toolbar" }, [rwSave, rwTest, rwSend]));
    if ((rw.queuedRemovals || []).length) rwBox.appendChild(el("div", { class: "hint", text: "Deleted from the program, waiting to be reported to Reeder in the next email: " + rw.queuedRemovals.join(", ") + "." }));
    rwBox.appendChild(rwMsg);

    var rwIn = rw.members.filter(function (r) { return !r.optedOutAt; });
    rwBox.appendChild(el("h4", { text: "Members in the program (" + rwIn.length + (rw.members.length > rwIn.length ? ", " + (rw.members.length - rwIn.length) + " opted out" : "") + ")" }));
    var rwEnrolled = {};
    rw.members.forEach(function (r) { if (!r.optedOutAt) rwEnrolled[r.memberNumber] = r; });
    if (!rw.members.length) rwBox.appendChild(el("div", { class: "hint", text: "Nobody has opted in yet." }));
    else rwBox.appendChild(el("div", { class: "tablewrap" }, [tkEnhanceTable(el("table", { class: "grid static" }, [
      el("thead", {}, [el("tr", {}, ["Name", "Email", "Member #", "Opt-In", "Opt-Out", "Status", "Status Changed", "Notified Reeder", ""].map(function (h) { return el("th", { text: h }); }))]),
      el("tbody", {}, rw.members.map(function (r) {
        var rwDel = el("button", { class: "btn", type: "button" }, ["Delete"]);
        rwDel.addEventListener("click", function () {
          if (!window.confirm("Delete " + r.name + " from the Reeder Rewards? The entry, including the opt-in and opt-out dates, is removed from this list and the Reeder Rewards tab. This cannot be undone.")) return;
          var tell = window.confirm("Should Reeder also be told that " + r.name + " has opted out?\n\nOK = include " + r.name + " in the next email sent to Reeder\nCancel = delete without telling Reeder");
          rwCall("reeder_member_delete", { memberNumber: r.memberNumber, notifyReeder: tell }, rwDel, "");
        });
        var rm;
        if (r.optedOutAt) {
          rm = el("button", { class: "btn", type: "button" }, ["Opt in again"]);
          rm.addEventListener("click", function () { rwCall("reeder_member_set", { memberNumber: r.memberNumber, enrolled: true }, rm, r.name + " opted back in."); });
        } else {
          rm = el("button", { class: "btn", type: "button" }, ["Opt out"]);
          rm.addEventListener("click", function () {
            if (!window.confirm("Opt " + r.name + " out of the Reeder Rewards? They stay listed on the Reeder Rewards tab as opted out, and no more emails are sent to Reeder when they sign in.")) return;
            rwCall("reeder_member_set", { memberNumber: r.memberNumber, enrolled: false }, rm, r.name + " opted out.");
          });
        }
        var notifyBtn = el("button", { class: "btn", type: "button" }, [rwPending(r) ? "Queued" : "Notify Reeder"]);
        if (rwPending(r)) { notifyBtn.disabled = true; notifyBtn.title = "Already waiting for the next email to Reeder"; }
        else notifyBtn.addEventListener("click", function () { rwCall("reeder_flag", { memberNumber: r.memberNumber }, notifyBtn, r.name + " will be included in the next email to Reeder."); });
        return el("tr", {}, [r.name, r.email, r.memberNumber, fmtDateTime(r.addedAt), r.optedOutAt ? fmtDateTime(r.optedOutAt) : "", r.optedOutAt ? "Opted out" : "Opted in", r.statusChangedAt ? fmtDateTime(r.statusChangedAt) : "", r.lastNotifiedAt ? fmtDateTime(r.lastNotifiedAt) : "never"]
          .map(function (c) { return el("td", { text: String(c) }); }).concat([el("td", { class: "actions-cell" }, [notifyBtn, " ", rm, " ", rwDel])]));
      }))
    ]), "reeder-members")]));
    var rwSearch = el("input", { type: "search", placeholder: "Add a member: search by name or member #…", "aria-label": "Search roster to add to the Reeder Rewards", style: "width:100%;max-width:360px" });
    var rwResults = el("div", { class: "tablewrap" });
    rwSearch.addEventListener("input", function () {
      var q = rwSearch.value.trim().toLowerCase();
      rwResults.innerHTML = "";
      if (!q) return;
      var matches = (state.members || []).filter(function (m) {
        return !rwEnrolled[m.memberNumber] && ((L.fullName(m) || "").toLowerCase().indexOf(q) !== -1 || String(m.memberNumber || "").toLowerCase().indexOf(q) !== -1);
      }).slice(0, 15);
      if (!matches.length) { rwResults.appendChild(el("div", { class: "hint", text: "No match (or already in the program)." })); return; }
      rwResults.appendChild(el("table", { class: "grid static" }, [el("tbody", {}, matches.map(function (m) {
        var add = el("button", { class: "btn primary", type: "button" }, ["Add"]);
        add.addEventListener("click", function () { rwCall("reeder_member_set", { memberNumber: m.memberNumber, enrolled: true }, add, "Added " + (L.fullName(m) || m.memberNumber) + " to the program."); });
        return el("tr", {}, [el("td", { text: L.fullName(m) || "" }), el("td", { text: m.email || "" }), el("td", { text: String(m.memberNumber || "") }), el("td", {}, [add])]);
      }))]));
    });
    rwBox.appendChild(el("div", { class: "toolbar" }, [rwSearch]));
    rwBox.appendChild(rwResults);
    rwBox.appendChild(resultEmailBox("reeder"));
    adminSec.reeder = makeCollapsible(rwBox, "dev:reeder");

    // Two emails built the same way: a picture of a page, emailed to a list every few days. The club computer's sync task
    // takes the picture (it checks in with the website about every 5 minutes), so Send now / Send test only queue a request.
    function mailPanel(k) {
      var dm = state.dev[k.key] || { settings: {}, checks: {}, history: [] }, dms = dm.settings || {}, dmChk = dm.checks || {};
      var dmBox = el("div", { class: "panel pw-form wide" }, [el("h3", { text: k.title }),
        el("div", { class: "hint", text: "Emails a picture of " + k.picture + " to the people below " + (k.meeting ? "before each meeting" : "every few days") + ". The club computer takes the picture, so it has to be on; it checks in with the website about every 5 minutes. Press Send test to me first: it sends the real picture to the admin mailbox only and does not change the schedule." })]);
      var dmMsg = el("div", { class: "hint", role: "status" });
      function dmSay(cls, text) { dmMsg.className = cls; dmMsg.textContent = text; }
      function dmCall(action, payload, btn, doneText) {
        if (btn) btn.disabled = true;
        dmSay("hint", "Working…");
        payload.kind = k.kind;
        devApi(action, payload).then(function (j) {
          if (btn) btn.disabled = false;
          if (j && j.ok) { state.dev[k.key + "Note"] = doneText || j.message || ""; applyDev(j, false); }
          else dmSay("errors", (j && j.error) || "That did not work.");
        }).catch(function () { if (btn) btn.disabled = false; dmSay("errors", "Could not reach the server. Nothing was changed."); });
      }
      if (state.dev[k.key + "Note"]) { dmSay("success", state.dev[k.key + "Note"]); state.dev[k.key + "Note"] = ""; }

      var dmPolled = dm.lastPollAt ? new Date(dm.lastPollAt).getTime() : 0, dmStale = !dmPolled || Date.now() - dmPolled > 30 * 60000;
      function dmLine(ok, text) { return el("li", { style: "list-style:none;margin-left:-20px", text: (ok ? "✔ " : "✖ ") + text }); }
      dmBox.appendChild(el("h4", { text: "Is it ready?" }));
      dmBox.appendChild(el("ul", {}, [
        dmLine(dmChk.syncToken, dmChk.syncToken ? "Sync token created, so the club computer can be asked to work" : "No sync token yet: create one under Data Import"),
        dmLine(dmChk.smtp, dmChk.smtp ? "Email is set up on the server" : "Email is not set up on the server (SMTP settings in secrets.php)"),
        dmLine(dmChk.recipients > 0, (dmChk.recipients || 0) + " recipient" + (dmChk.recipients === 1 ? "" : "s") + " saved"),
        dmLine(!dmStale, "Club computer last checked in: " + (dmPolled ? fmtDateTime(dm.lastPollAt) + (dmStale ? " (over 30 minutes ago; it may be off)" : "") : "not yet (this fills in after its next check)"))
      ]));

      var dmOn = el("input", { type: "checkbox" }); dmOn.checked = !!dms.enabled;
      var dmDays = el("input", { type: "number", min: "1", max: "30", step: "1", "aria-label": "Send every this many days", style: "width:80px" }); dmDays.value = String(dms.everyDays || 3);
      var dmBefore = el("input", { type: "number", min: "0", max: "27", step: "1", "aria-label": "Days before the next meeting", style: "width:80px" }); dmBefore.value = String(dms.daysBefore === undefined ? 3 : dms.daysBefore);
      var dmTime = el("input", { type: "time", "aria-label": "Time of day, Eastern" }); dmTime.value = dms.time || "07:00";
      var dmStart = el("input", { type: "date", "aria-label": "Start date" }); dmStart.value = dms.startDate || "";
      var dmEnd = el("input", { type: "date", "aria-label": "End date" }); dmEnd.value = dms.endDate || "";
      var dmTo = el("textarea", { rows: "4", "aria-label": "Recipients", placeholder: "One email address per line", style: "width:100%;max-width:460px;font-family:inherit;font-size:14px;padding:8px 10px;border:1px solid #e3e6ea;border-radius:7px" }); dmTo.value = dms.recipients || "";
      var dmSubject = el("input", { type: "text", maxlength: "200", "aria-label": "Email subject", style: "width:100%" }); dmSubject.value = dms.subject || "";
      var dmIntro = el("textarea", { rows: "3", maxlength: "2000", "aria-label": "Message above the picture", style: "width:100%;font-family:inherit;font-size:14px;padding:8px 10px;border:1px solid #e3e6ea;border-radius:7px" }); dmIntro.value = dms.intro || "";
      dmBox.appendChild(el("h4", { text: "Settings" }));
      dmBox.appendChild(el("label", { class: "ctl" }, [dmOn, " Enable automatic email (untick to disable, then press Save settings; Send now and Send test still work)"]));
      dmBox.appendChild(el("div", { class: "hint", style: "font-weight:600", text: "Automatic email is currently " + (dms.enabled ? "ENABLED." : "DISABLED.") }));
      dmBox.appendChild(el("div", { class: "toolbar" }, [el("label", { class: "ctl" }, k.meeting ? ["Send ", dmBefore, " days before the next meeting, at ", dmTime, " (Eastern)"] : ["Every ", dmDays, " days at ", dmTime, " (Eastern)"])]));
      if (k.meeting) dmBox.appendChild(el("div", { class: "hint", text: "Meetings are the first Tuesday of each month; 0 days sends on the meeting day." + (dm.nextMeeting ? " Next meeting to be emailed: " + L.formatDate(dm.nextMeeting) + "." : "") }));
      if (!k.meeting) dmBox.appendChild(el("div", { class: "toolbar" }, [el("label", { class: "ctl" }, ["Start date (optional) ", dmStart]), el("label", { class: "ctl" }, ["End date (optional; blank = keep sending) ", dmEnd])]));
      dmBox.appendChild(el("label", { class: "ctl stack" }, ["Recipients", dmTo]));
      dmBox.appendChild(el("ul", { class: "hint", style: "margin:0 0 6px;padding-left:18px" }, [
        "One address per line (commas, semicolons or spaces also work).",
        "Plain addresses only, for example john@example.com, not John Smith <john@example.com>.",
        "Up to 25 addresses; any after the first 25 are dropped when you save. Duplicates are removed.",
        "If any address is invalid, nothing is saved. At least one is needed to enable the automatic email.",
        "Each person gets a separate email. Send test to me goes only to the admin mailbox.",
        "Send now to everyone uses the saved list, so save any changes first."
      ].map(function (t) { return el("li", { text: t }); })));
      dmBox.appendChild(el("label", { class: "ctl stack" }, ["Subject", dmSubject]));
      dmBox.appendChild(el("label", { class: "ctl stack" }, ["Message above the picture", dmIntro]));
      var dmSig = el("textarea", { rows: "5", maxlength: "1000", "aria-label": "Signature below the picture", style: "width:100%;font-family:inherit;font-size:14px;padding:8px 10px;border:1px solid #e3e6ea;border-radius:7px" }); dmSig.value = dms.signature || "";
      dmBox.appendChild(el("label", { class: "ctl stack" }, ["Signature (below the picture, with the club logo; blank = none)", dmSig]));
      var dmSave = el("button", { class: "btn primary", type: "button" }, ["Save settings"]);
      dmSave.addEventListener("click", function () {
        dmCall("dashmail_save", { enabled: dmOn.checked, everyDays: Number(dmDays.value) || 0, daysBefore: dmBefore.value, time: dmTime.value, startDate: k.meeting ? "" : dmStart.value, endDate: k.meeting ? "" : dmEnd.value, recipients: dmTo.value, subject: dmSubject.value, intro: dmIntro.value, signature: dmSig.value }, dmSave, k.title + " settings saved.");
      });
      var dmTest = el("button", { class: "btn", type: "button" }, ["Send test to me"]);
      dmTest.addEventListener("click", function () { dmCall("dashmail_send", { test: true }, dmTest, ""); });
      var dmNow = el("button", { class: "btn", type: "button" }, ["Send now to everyone"]);
      dmNow.addEventListener("click", function () {
        var n = dmChk.recipients || 0;
        if (!n) { dmSay("errors", "Save at least one recipient first."); return; }
        if (!window.confirm("Send the " + k.title + " to " + n + " recipient" + (n === 1 ? "" : "s") + " now?" + (k.meeting ? " The automatic schedule is not changed." : " The next automatic email is then counted from today."))) return;
        dmCall("dashmail_send", { test: false }, dmNow, "");
      });
      var dmCheck = el("button", { class: "btn", type: "button" }, ["Check status"]);
      dmCheck.addEventListener("click", function () {
        dmCheck.disabled = true; dmSay("hint", "Checking…");
        devApi("status").then(function (j) { state.dev[k.key + "Note"] = "Status updated."; applyDev(j, false); }).catch(function () { dmCheck.disabled = false; dmSay("errors", "Could not reach the server."); });
      });
      dmBox.appendChild(el("div", { class: "toolbar" }, [dmSave, dmTest, dmNow, dmCheck]));
      dmBox.appendChild(dmMsg);
      dmBox.appendChild(el("div", { class: "hint", text: (k.kind === "dashboard" ? "Type {{percent}} in the subject or message to insert the current percentage of members renewed. " : "") + "Save settings first if you changed the subject, message or signature: the test uses the saved ones. The test and Send now take up to about 5 minutes (the club computer's next check); press Check status to see the result." }));

      var dmNotes = [];
      if (dm.claimedAt) dmNotes.push("Being made now by the club computer (" + (dm.claimedTrigger === "test" ? "test" : "send") + ").");
      else if (dm.requestedAt) dmNotes.push((dm.requestedTest ? "Test" : "Send now") + " requested " + fmtDateTime(dm.requestedAt) + ". It starts at the club computer's next check-in (within about 5 minutes).");
      if (dm.claimedAt || dm.requestedAt) { /* the request in progress is the news; the schedule is shown once it finishes */ }
      else if (dm.ended) dmNotes.push("Automatic sending has ended (the end date has passed).");
      else if (!dms.enabled) dmNotes.push("Automatic sending is off.");
      else if (!dm.nextDueAt) dmNotes.push("Automatic sending is on but there are no recipients, so nothing will be sent.");
      else dmNotes.push(new Date(dm.nextDueAt).getTime() <= Date.now()
        ? "An automatic email is due now and goes out at the club computer's next check-in (within about 5 minutes)."
        : "Next automatic email: " + fmtDateTime(dm.nextDueAt) + " or soon after (when the club computer next checks in).");
      dmNotes.push(dm.lastSentAt ? "Last email to the list: " + fmtDateTime(dm.lastSentAt) + "." : "Nothing has been sent to the list yet.");
      dmBox.appendChild(el("div", { class: "hint", style: "font-weight:600", text: dmNotes.join(" ") }));
      if ((dm.history || []).length) {
        dmBox.appendChild(el("h4", { text: "Recent runs" }));
        var dmKinds = { scheduled: "Automatic", manual: "Send now", test: "Test" };
        dmBox.appendChild(el("div", { class: "tablewrap" }, [tkEnhanceTable(runsTable(el("table", { class: "grid static" }, [
          el("thead", {}, [el("tr", {}, ["Date", "Type", "Result", "Details", "How to correct", ""].map(function (h) { return el("th", { text: h }); }))]),
          el("tbody", {}, dm.history.map(function (r) {
            return el("tr", {}, [fmtDateTime(r.at), dmKinds[r.trigger] || r.trigger || "", r.ok ? "Sent" : "Failed", r.message || "", L.jobFix(r.ok, r.message)].map(function (c) { return el("td", { text: String(c) }); }).concat([deleteRunCell(k.kind, r)]));
          }))
        ])), k.key + "-history")]));
      }
      dmBox.appendChild(resultEmailBox(k.kind));
      adminSec[k.key] = makeCollapsible(dmBox, "dev:" + k.key);
    }
    mailPanel({ key: "dashmail", kind: "dashboard", title: "Dashboard email", picture: "the Dashboard (the first page)" });
    mailPanel({ key: "membmail", kind: "membership", title: "Membership email", picture: "the Monthly Meeting page for last month", meeting: true });

    // Insurance waiver job: scheduled the same way as the emails above, but the club computer downloads new waiver PDFs.
    (function waiverPanel() {
      var wj = state.dev.waivers || { settings: {}, checks: {}, history: [] }, ws = wj.settings || {}, wc = wj.checks || {};
      // Shown in this browser's own time zone, 12-hour; the schedule itself is set in Eastern time.
      function localTime(iso) {
        var d = new Date(iso);
        return isNaN(d.getTime()) ? "" : d.toLocaleString("en-US", { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short" });
      }
      var box = el("div", { class: "panel pw-form wide" }, [el("h3", { text: "Insurance waivers" }),
        el("div", { class: "hint", text: "Processes the emails about a waiver (the word is in the subject, or in the text of an email that has a PDF or a OneDrive link) in the folders listed below (Inbox and Junk Mail unless you change them) of the mailbox below: saves their PDFs and a copy of each email to the insurance waiver folder on the club computer, then moves the email into the folder below (nothing is deleted). It does not redact or upload anything to ClubExpress: a person still has to match each form to its signer(s). The club computer has to be on; it checks in with the website about every 5 minutes." })]);
      var msg = el("div", { class: "hint", role: "status" });
      function say(cls, text) { msg.className = cls; msg.textContent = text; }
      function call(action, payload, btn, doneText) {
        btn.disabled = true; say("hint", "Working…");
        devApi(action, payload).then(function (j) {
          btn.disabled = false;
          if (j && j.ok) { state.dev.waiversNote = doneText || j.message || ""; applyDev(j, false); }
          else say("errors", (j && j.error) || "That did not work.");
        }).catch(function () { btn.disabled = false; say("errors", "Could not reach the server. Nothing was changed."); });
      }
      if (state.dev.waiversNote) { say("success", state.dev.waiversNote); state.dev.waiversNote = ""; }

      var polled = wj.lastPollAt ? new Date(wj.lastPollAt).getTime() : 0, stale = !polled || Date.now() - polled > 30 * 60000;
      function line(ok, text) { return el("li", { style: "list-style:none;margin-left:-20px", text: (ok ? "✔ " : "✖ ") + text }); }
      box.appendChild(el("h4", { text: "Is it ready?" }));
      box.appendChild(el("ul", {}, [
        line(wc.syncToken, wc.syncToken ? "Sync token created, so the club computer can be asked to work" : "No sync token yet: create one under Data Import"),
        line(wc.smtp, wc.smtp ? "Email is set up on the server" : "Email is not set up on the server (SMTP settings in secrets.php)"),
        line(!stale, "Club computer last checked in: " + (polled ? localTime(wj.lastPollAt) + (stale ? " (over 30 minutes ago; it may be off)" : "") : "not yet (this fills in after its next check)"))
      ]));
      box.appendChild(el("div", { class: "hint" }, ["Run log on the club computer: ", el("a", { href: "etccwaiver://log", title: "Opens sync-members.local.log on the club computer", text: "open the log file" }), " (works on the club computer only, once its link handler is registered)."]));

      var on = el("input", { type: "checkbox" }); on.checked = !!ws.enabled;
      var days = el("input", { type: "number", min: "1", max: "30", step: "1", "aria-label": "Run every this many days", style: "width:80px" }); days.value = String(ws.everyDays || 1);
      var time = el("input", { type: "time", "aria-label": "Time of day, Eastern" }); time.value = ws.time || "07:00";
      var start = el("input", { type: "date", "aria-label": "Start date" }); start.value = ws.startDate || "";
      var end = el("input", { type: "date", "aria-label": "End date" }); end.value = ws.endDate || "";
      var readFrom = el("input", { type: "email", maxlength: "200", "aria-label": "Email to read from", style: "width:100%;max-width:460px" }); readFrom.value = ws.readFrom || "etccwebsite.membership@gmail.com";
      var folder = el("input", { type: "text", maxlength: "100", "aria-label": "Folder to file in", style: "width:100%;max-width:460px" }); folder.value = ws.folder || "Insurance Waivers";
      box.appendChild(el("h4", { text: "Settings" }));
      box.appendChild(el("label", { class: "ctl stack" }, ["Email to read from", readFrom]));
      box.appendChild(el("label", { class: "ctl stack" }, ["Folder to file in", folder]));
      var scanBox = el("textarea", { rows: "3", "aria-label": "Folders to scan", style: "width:100%;max-width:460px;font-family:inherit;font-size:14px;padding:8px 10px;border:1px solid #e3e6ea;border-radius:7px" }); scanBox.value = ws.scanFolders || "Inbox\nJunk Mail";
      box.appendChild(el("label", { class: "ctl stack" }, ["Folders to scan for waiver emails (one per line)", scanBox]));
      box.appendChild(el("div", { class: "hint", text: "Default: Inbox and Junk Mail (Gmail's Spam folder). Add any other Gmail label by name, up to 10. Every folder listed must exist or the run stops and says which one is missing. Do not list the filing folder. An email found in the junk folder is filed in the folder above like any other." }));
      box.appendChild(el("div", { class: "hint", text: "The folder is a Gmail label in that mailbox. The club computer needs an app password file for the mailbox; if it is missing, the run's history row names the file." }));
      box.appendChild(el("label", { class: "ctl" }, [on, " Enable the scheduled download (untick to disable, then press Save settings; Run now still works)"]));
      box.appendChild(el("div", { class: "hint", style: "font-weight:600", text: "Scheduled download is currently " + (ws.enabled ? "ENABLED." : "DISABLED.") }));
      // Either every N days at a time of day, or every N hours around the clock.
      var unit = el("select", { "aria-label": "Run every days or hours" }, [el("option", { value: "days", text: "days" }), el("option", { value: "hours", text: "hours" })]);
      unit.value = ws.everyHours ? "hours" : "days";
      if (ws.everyHours) days.value = String(ws.everyHours);
      var atPart = el("span", {}, [" at ", time, " (Eastern)"]);
      function showUnit() { var hours = unit.value === "hours"; days.max = hours ? "23" : "30"; atPart.style.display = hours ? "none" : ""; }
      unit.addEventListener("change", showUnit); showUnit();
      box.appendChild(el("div", { class: "toolbar" }, [el("label", { class: "ctl" }, ["Every ", days, " ", unit, atPart])]));
      box.appendChild(el("div", { class: "hint", text: "By hours, the next run is that long after the last one (any kind). The club computer checks about every 5 minutes, so a run can start a few minutes late. If the result email is set to Every run, you get one for each." }));
      box.appendChild(el("div", { class: "toolbar" }, [el("label", { class: "ctl" }, ["Start date (optional) ", start]), el("label", { class: "ctl" }, ["End date (optional; blank = keep running) ", end])]));
      box.appendChild(el("div", { class: "hint", text: "Each run sends one email, set under Job result email below: how many new waivers are waiting, who had a waiver, links to each, and any error with how to fix it. Because it has member names, send it only to people who may see them." }));
      var onlyFound = el("input", { type: "checkbox" }); onlyFound.checked = !!ws.onlyWhenFound;
      box.appendChild(el("label", { class: "ctl" }, [onlyFound, " Only send the result email when an insurance waiver email is found to process"]));
      box.appendChild(el("div", { class: "hint", text: "When ticked, a run that finds no waiver email sends no result email. A run that fails still sends it if the setting below is Every run or Failures only, so a problem is not hidden." }));
      var trustBox = el("textarea", { rows: "3", "aria-label": "Trusted senders", placeholder: "One address or domain per line (optional)", style: "width:100%;max-width:460px;font-family:inherit;font-size:14px;padding:8px 10px;border:1px solid #e3e6ea;border-radius:7px" }); trustBox.value = ws.trustedSenders || "";
      box.appendChild(el("label", { class: "ctl stack" }, ["Also open OneDrive links in email from (optional)", trustBox]));
      box.appendChild(el("div", { class: "hint", text: "The club computer opens a OneDrive folder link only in mail from a club address (etccwebsite.*@gmail.com) or from a sender listed here. Use the exact address the email came from (in Gmail: Show original). A OneDrive share notice usually comes from a Microsoft address; listing a whole domain such as onedrive.com lets anyone with a OneDrive account make the club computer download their folder, so prefer an exact address. Up to 10." }));
      var purge = el("input", { type: "number", min: "0", max: "3650", "aria-label": "Delete recent runs older than this many days", style: "width:80px" }); purge.value = ws.purgeDays || 0;
      box.appendChild(el("label", { class: "ctl" }, ["Delete recent runs older than ", purge, " days (0 = keep them all)"]));
      var save = el("button", { class: "btn primary", type: "button" }, ["Save settings"]);
      save.addEventListener("click", function () {
        call("waiver_save", { purgeDays: Number(purge.value) || 0, trustedSenders: trustBox.value, scanFolders: scanBox.value, onlyWhenFound: onlyFound.checked, readFrom: readFrom.value, folder: folder.value, enabled: on.checked, everyDays: unit.value === "hours" ? (ws.everyDays || 1) : Number(days.value) || 0, everyHours: unit.value === "hours" ? (Number(days.value) || -1) : 0, time: time.value, startDate: start.value, endDate: end.value }, save, "Insurance waivers settings saved.");
      });
      var run = el("button", { class: "btn", type: "button" }, ["Run now"]);
      run.addEventListener("click", function () { call("waiver_run", {}, run, ""); });
      var check = el("button", { class: "btn", type: "button" }, ["Check status"]);
      check.addEventListener("click", function () { call("status", undefined, check, "Status updated."); });
      box.appendChild(el("div", { class: "toolbar" }, [save, run, check]));
      box.appendChild(msg);

      var notes = [];
      if (wj.claimedAt) notes.push("Running now on the club computer.");
      else if (wj.requestedAt) notes.push("Run now requested " + localTime(wj.requestedAt) + ". It starts at the club computer's next check-in (within about 5 minutes).");
      if (wj.claimedAt || wj.requestedAt) { /* the run in progress is the news; the schedule is shown once it finishes */ }
      else if (wj.ended) notes.push("Scheduled runs have ended (the end date has passed).");
      else if (!ws.enabled) notes.push("The schedule is off.");
      else if (wj.nextDueAt) notes.push(new Date(wj.nextDueAt).getTime() <= Date.now()
        ? "A scheduled run is due now and starts at the club computer's next check-in (within about 5 minutes)."
        : "Next scheduled run: " + localTime(wj.nextDueAt) + " or soon after.");
      notes.push(wj.lastSentAt ? "Last successful run: " + localTime(wj.lastSentAt) + "." : "No successful run yet.");
      box.appendChild(el("div", { class: "hint", style: "font-weight:600", text: notes.join(" ") }));
      if ((wj.history || []).length) {
        box.appendChild(el("h4", { text: "Recent runs" }));
        // Few columns, each a small stack, so the table fits the card without scrolling sideways.
        box.appendChild(el("div", { class: "tablewrap" }, [tkEnhanceTable(runsTable(el("table", { class: "grid static" }, [
          el("thead", {}, [el("tr", {}, ["Date", "Result", "Emails found", "Members with waivers", "Added to profiles", "Details", ""].map(function (h) { return el("th", { text: h }); }))]),
          el("tbody", {}, wj.history.map(function (r) {
            var result = !r.ok ? "Failed" : r.saved ? "New waivers saved" : "Nothing new";
            var n = function (v) { return v === null || v === undefined ? "—" : String(v); };
            var mails = r.emailList || [];
            // One block per found email: subject, sender, when it was sent and the link to it.
            var mailCell = el("td", {}, [el("div", { text: r.emails === null || r.emails === undefined ? "—" : r.emails + (r.emails === 1 ? " email" : " emails") })]);
            mails.forEach(function (m) {
              var block = el("div", { style: "margin-top:6px" }, [el("div", { style: "font-weight:600", text: m.subject || "(no subject)" }),
                el("div", { text: m.from || "" }), el("div", { text: m.date ? localTime(m.date) : "" })]);
              // Rows recorded since the email's text started being kept open it right here.
              if (typeof m.body === "string") {
                var view = el("button", { class: "btn", type: "button", style: "margin-top:4px" }, ["View email"]);
                view.addEventListener("click", function () { showFoundEmail(m, m.date ? localTime(m.date) : ""); });
                block.appendChild(view);
              }
              mailCell.appendChild(block);
            });
            if (!mails.length && (r.emailDates || []).length) mailCell.appendChild(el("div", { text: r.emailDates.map(localTime).join("; ") }));
            // A waiver still waiting to be matched to a member is a link that opens the saved PDF on the club computer.
            var waiverNamesCell = function (names) {
              var td = el("td", {});
              if (!names.length) { td.textContent = "—"; return td; }
              names.forEach(function (nm) {
                var pdf = /^waiting: (.+\.pdf)$/i.exec(nm);
                td.appendChild(pdf ? el("div", {}, ["waiting: ", el("a", { href: "etccwaiver://open?f=" + encodeURIComponent(pdf[1]), title: "Opens the saved PDF on the club computer", text: pdf[1] })]) : el("div", { text: nm }));
              });
              return td;
            };
            var members = mails.reduce(function (all, m) { return all.concat(m.members || []); }, []);
            var fix = L.jobFix(r.ok, r.message);
            var details = el("td", {}, [el("div", { text: r.message || "" })]);
            if (fix) details.appendChild(el("div", { style: "margin-top:6px" }, [el("b", { text: "How to correct: " }), fix]));
            var text = function (t) { return el("td", { text: t }); };
            return el("tr", {}, [el("td", {}, [el("div", { text: localTime(r.at) }), el("div", { class: "hint", text: r.trigger === "scheduled" ? "Automatic" : "Run now" })]),
              text(result), mailCell, waiverNamesCell(members), text(n(r.added)), details, deleteRunCell("waivers", r)]);
          }))
        ])), "waivers-history")]));
      }
      box.appendChild(resultEmailBox("waivers"));
      adminSec.waivers = makeCollapsible(box, "dev:waivers");
    })();

    // Email log: every email the website sent (or failed to send), newest first. View opens the full message; Delete
    // removes just that entry. Secret links inside a message are hidden in the stored copy.
    var elog = state.dev.emailLog || [];
    var elBox = el("div", { class: "panel pw-form wide xwide" }, [el("h3", { text: "Email log" }),
      el("div", { class: "hint", text: "Every email the website sends, newest first (the last 500 are kept). Sign-in and password-reset links inside a message are shown as [hidden]." })]);
    function showEmail(entry) {
      var old = document.getElementById("emailLogModal");
      if (old) old.remove();
      function close() { var m = document.getElementById("emailLogModal"); if (m) m.remove(); }
      var closeBtn = el("button", { class: "btn", type: "button" }, ["Close"]);
      closeBtn.addEventListener("click", close);
      var printBtn = el("button", { class: "btn", type: "button" }, ["🖨 Print"]);
      printBtn.addEventListener("click", function () { document.body.classList.add("print-modal"); window.print(); document.body.classList.remove("print-modal"); });
      var meta = el("div", { style: "margin-bottom:10px;line-height:1.6" }, [
        el("div", {}, [el("b", { text: "Date: " }), fmtDateTime(entry.at)]),
        el("div", {}, [el("b", { text: "To: " }), entry.to || ""]),
        entry.cc ? el("div", {}, [el("b", { text: "Cc: " }), entry.cc]) : null,
        entry.bcc ? el("div", {}, [el("b", { text: "Bcc: " }), entry.bcc]) : null,
        el("div", {}, [el("b", { text: "Subject: " }), entry.subject || ""]),
        el("div", {}, [el("b", { text: "Status: " }), entry.ok ? "Sent" : "Failed" + (entry.error ? " — " + entry.error : "")])
      ]);
      var bodyBox = el("pre", { style: "white-space:pre-wrap;word-break:break-word;font-family:inherit;font-size:14px;background:#f6f7f9;border:1px solid #e3e6ea;border-radius:7px;padding:12px;margin:0" });
      bodyBox.textContent = entry.body || "";
      var card = el("div", { class: "modal-body", style: "background:#fff;border-radius:10px;padding:18px;max-width:760px;width:92%;max-height:86vh;overflow:auto" }, [
        el("div", { class: "toolbar no-print" }, [el("h3", { text: "Email", style: "margin:0" }), el("span", { class: "spacer" }), printBtn, closeBtn]), meta, bodyBox]);
      var overlay = el("div", { id: "emailLogModal", style: "position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:1000" }, [card]);
      overlay.addEventListener("click", function (e) { if (e.target === overlay) close(); });
      document.body.appendChild(overlay);
    }
    if (!elog.length) elBox.appendChild(el("div", { class: "hint", text: "No emails have been sent yet." }));
    else elBox.appendChild(el("div", { class: "tablewrap" }, [tkEnhanceTable(el("table", { class: "grid static" }, [
      el("thead", {}, [el("tr", {}, ["Date", "To", "Cc", "Bcc", "Subject", "Status", ""].map(function (h) { return el("th", { text: h }); }))]),
      el("tbody", {}, elog.map(function (r) {
        var view = el("button", { class: "btn", type: "button" }, ["View"]);
        view.addEventListener("click", function () {
          view.disabled = true;
          devApi("email_log_get", { id: r.id }).then(function (j) {
            view.disabled = false;
            if (j && j.ok) showEmail(j.email); else window.alert((j && j.error) || "Could not open that email.");
          }).catch(function () { view.disabled = false; window.alert("Could not reach the server."); });
        });
        var del = el("button", { class: "btn", type: "button" }, ["Delete"]);
        del.addEventListener("click", function () {
          if (!window.confirm("Delete this log entry (" + (r.subject || "email") + " to " + r.to + ")? This only removes the log entry; it cannot be undone.")) return;
          del.disabled = true;
          devApi("email_log_delete", { id: r.id }).then(function (j) {
            del.disabled = false;
            if (j && j.ok) applyDev(j, false); else window.alert((j && j.error) || "Could not delete that entry.");
          }).catch(function () { del.disabled = false; window.alert("Could not reach the server. Nothing was changed."); });
        });
        return el("tr", {}, [fmtDateTime(r.at), r.to, r.cc, r.bcc, r.subject, r.ok ? "Sent" : "Failed"].map(function (c) { return el("td", { text: String(c == null ? "" : c) }); })
          .concat([el("td", { class: "actions-cell" }, [view, " ", del])]));
      }))
    ]), "email-log")]));
    adminSec.emaillog = makeCollapsible(elBox, "dev:emaillog");

    adminSec.system = makeCollapsible(el("div", { class: "panel" }, [el("h3", { text: "System check" }), el("div", { id: "devSystem" })]), "dev:system");
    // The sections are shown grouped by job, not in the order they are built above.
    [["Membership data", [adminSec.importMembers, adminSec.sync, adminSec.newPc, adminSec.renewal]],
      ["Members and programs", [adminSec.access, adminSec.reeder]],
      ["Jobs", [adminSec.dashmail, adminSec.membmail, adminSec.waivers]],
      ["Email", [adminSec.emaillog, adminSec.mail]],
      ["Passwords and system", [adminSec.sitePw, adminSec.adminPw, adminSec.system]]].forEach(function (g) {
      view.appendChild(el("h3", { class: "dev-group", text: g[0] }));
      g[1].forEach(function (panel) { view.appendChild(panel); });
    });
    setTimeout(renderSystemCheck, 0);
    return view;
  }

  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if (state.detailMember) { state.detailMember = null; renderDetailModal(); }
    else if (state.list) { state.list = null; renderListModal(); }
    else if (state.chartPage) { closeChartPage(); }
  });

  function init() {
    var h = (location.hash || "").replace("#", "");
    if (["dashboard", "renewals", "meeting", "members", "reeder", "access"].indexOf(h) !== -1) state.tab = h;
    buildHeaderMenu();
    renderViews();
    // Always open at the very top: stop the browser restoring an old scroll position on reload.
    try { if ("scrollRestoration" in history) history.scrollRestoration = "manual"; } catch (e) { /* ignore */ }
    window.scrollTo(0, 0);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
