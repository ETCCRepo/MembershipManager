---
name: ETCCMMCheckpoint
description: Full checkpoint for the MembershipManager project — runs the tests, builds (version bump), deploys via FTP, then commits and pushes to git. Use when the user says "checkpoint", "checkpoint everything", or invokes /ETCCMMCheckpoint (optionally with a version like 1.7), in the context of the MembershipManager project (Z:\Backup\websites\MembershipManager).
---

# ETCCMMCheckpoint

When this skill is invoked, treat it exactly as if the user sent this message:

> Run the full checkpoint procedure: test, bump the version, deploy, then commit and push.

Carry out that instruction directly, from `Z:\Backup\websites\MembershipManager\App`,
in this order, without asking before each step. Report what happened at each one.

1. **Test**: `npm test` (Node only; all parsing and metrics are in `src/*.js`). If any test
   fails, **stop** and tell the user — do not build or deploy broken/untested code. Note
   the PHP files are not covered by `npm test`; if they changed this session and `php` is
   available, also run `php -l` on each changed `.php` file.
2. **Build**: versions are `YYYY.MM.DD.NN` (build date + a two-digit counter that goes up on every build and restarts at 01 each day). `node build.js` picks the next one and stamps it into the footer; if the user gave an explicit version (e.g. `/ETCCMMCheckpoint 2026.10.19.05`), run it as `MEMBERSHIP_VERSION=2026.10.19.05 node build.js`. This writes the gitignored `ETCCMembership.html`. Report the version that shipped (the footer value, also in `version.json`).
3. **Deploy**: `bash deploy/ftp-deploy.sh` (reads `deploy/.ftp-credentials`). It uploads
   `app-bundle.html`, `_login.html`, `index.php`, `lib.php`, `members-import.php`,
   `logout.php`, the logo and `.htaccess`. It never touches live data
   (`members-data.json`, `member-import-history.json`, `login-attempts.json`) or
   `secrets.php`. Report the final listing. Never print the FTP password.
4. **Commit**: `git status` first, then stage changed files by name (never `git add -A`;
   never stage `secrets.php`, `.ftp-credentials`, or member data), and commit with a
   concise "why"-focused message matching `git log` style. `version.json` changes every
   build and should be included.
5. **Push**: `git push origin main`.
6. Report: commit hash, version, and the live URL
   https://etccapps.com/apps/membershipmanager/.

This is the **full** checkpoint; a bare "commit and push" request is lighter and should
not run this procedure.
