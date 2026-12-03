---
name: ETCCMMEnd
description: End-of-session wrap-up for the MembershipManager project — updates (or creates) PROJECT_STATUS.md with everything accomplished in the current session, then commits and pushes it, written so a brand-new Claude Code session can resume with no prior context. Use when the user says "wrap up", "end of session", "update project status", or invokes /ETCCMMEnd, in the context of the MembershipManager project (Z:\Backup\websites\MembershipManager).
---

# ETCCMMEnd

When this skill is invoked, treat it exactly as if the user sent this message:

> Update PROJECT_STATUS.md with everything we've accomplished today. Make it detailed enough that a brand-new Claude Code session can resume immediately without needing previous conversation history.

Carry out that instruction directly, from `Z:\Backup\websites\MembershipManager`:

1. Review the current conversation for everything accomplished this session: features
   added/changed, bugs found and fixed, files touched, tests/deploys run and their
   results, and any explicit decisions the user made (especially ones that reversed
   earlier assumptions — a future cold-start session needs the *current* truth).
2. Update `PROJECT_STATUS.md` at the repo root. If it doesn't exist yet, create it as a
   standalone briefing document with: project summary (ETCC Membership Manager — roster +
   Monthly Membership Report; PHP + one-file JS bundle; live at
   https://etccapps.com/apps/membershipmanager/), architecture pointers (`CLAUDE.md`,
   `App/deploy/README.md`), a "Checkpoint procedure" section (see `/ETCCMMCheckpoint`),
   a "Known issues" section, and the session log. Otherwise follow its existing structure:
   - Update the top "Last updated" line with today's date and a one-sentence summary.
   - Add a new dated session-writeup section (newest first) with *what* changed, *why*,
     and *what's still open* — include file paths, function names and gotchas.
   - Keep "Checkpoint procedure" and "Known issues" accurate; otherwise leave them alone.
   - Note the version (`App/version.json`) and whether the deployed code is ahead of the
     last checkpoint commit, or whether the `php` tests have not been run.
   - Never write secrets, FTP credentials, the login password, or real member data.
3. Stage `PROJECT_STATUS.md` (and only files clearly part of this documentation update),
   commit with a message describing the session's work (match `git log` style), and
   `git push origin main`.
4. Report back: confirm the doc was updated and pushed, and give the commit hash.

This skill does **not** build, deploy, or bump the version — that is
`/ETCCMMCheckpoint`. If there is uncommitted/undeployed work or an unrun test suite when
this runs, say so plainly in the report.
