"""Download the PDF attachments of "Waiver"/"Waivers" emails in the club webmaster Gmail Inbox.

    python App/sync/waivers_download.py [--dry-run] [--trash] [--out "Z:\\Backup\\ETCC\\Insurance Waivers"]

Without --trash the mailbox is opened read-only and nothing on Gmail changes (messages are fetched with BODY.PEEK).
With --trash (what the scheduled job uses; owner's decision 2026-12-05) each waiver email is first copied to the
"Emails" folder inside the output folder, then copied into the "Insurance Waivers" folder of the membership mailbox
(its own app password in App/sync/gmail-membership-app-password.local), and only then moved to the Gmail Trash -- only when a waiver PDF was obtained from
it with no problem. An email that gave no PDF (or whose OneDrive link failed) stays in the Inbox. Needs a Google app password in App/sync/gmail-app-password.local (git-ignored;
the owner types it in), one line holding the 16-character password.

Every saved PDF is recorded in waivers-manifest.json in the output folder, keyed by its SHA-256, so a re-run
only saves new files. The manifest is also where the ClubExpress upload step records which member got it.
A waiver email may link a OneDrive folder instead of attaching files. Those links are followed only in mail sent
from a club address (etccwebsite.*@gmail.com, which includes forwards), using waivers-onedrive.js (Node + Chrome).
Python needs only the standard library.
"""
import argparse
import email
import hashlib
import html
import imaplib
import json
import os
import re
import subprocess
import sys
import tempfile
import zipfile
from email import policy
from email.utils import parsedate_to_datetime

ACCOUNT = "etccwebsite.webmanager@gmail.com"
DEFAULT_OUT = r"Z:\Backup\ETCC\Insurance Waivers"
HERE = os.path.dirname(os.path.abspath(__file__))
PASSWORD_FILE = os.path.join(HERE, "gmail-app-password.local")
MANIFEST = "waivers-manifest.json"
COPY_ACCOUNT = "etccwebsite.membership@gmail.com"
COPY_FOLDER = "Insurance Waivers"  # matched in that mailbox ignoring case, also as a sub-folder
COPY_PASSWORD_FILE = os.path.join(HERE, "gmail-membership-app-password.local")
SUBJECT_RE = re.compile(r"\bwaivers?\b", re.IGNORECASE)
# The website's own mail about this job also says "waiver" in its subject: never treat it as a waiver email.
OWN_MAIL_RE = re.compile(r"^(Insurance waiver job: (succeeded|FAILED)|\d+ new insurance waivers? (is|are) waiting for review)$")
CLUB_SENDER_RE = re.compile(r"etccwebsite\.[a-z]+@gmail\.com", re.IGNORECASE)
LINK_RE = re.compile(r"""https://1drv\.ms/[^\s"'<>]+""")
MAX_PDF = 25 * 1024 * 1024


def safe_name(name, fallback="waiver.pdf"):
    """A file name taken from an email is untrusted: keep only a plain, Windows-safe base name."""
    name = re.split(r"[\\/]", name or "")[-1]
    name = re.sub(r'[<>:"|?*\x00-\x1f]', "_", name).strip(" .")
    stem, ext = os.path.splitext(name or fallback)
    if ext.lower() != ".pdf":
        stem, ext = stem + ext, ".pdf"
    stem = stem[:120].rstrip(" .") or "waiver"
    if re.fullmatch(r"(?i)con|prn|aux|nul|com\d|lpt\d", stem):
        stem = "_" + stem
    return stem + ".pdf"


def pdf_attachments(msg):
    """(file name, bytes) for every part that really is a PDF, including ones inside forwarded messages."""
    for part in msg.walk():
        if part.is_multipart():
            continue
        name = part.get_filename()
        if part.get_content_type() != "application/pdf" and not (name or "").lower().endswith(".pdf"):
            continue
        data = part.get_payload(decode=True)
        if data and b"%PDF-" in data[:1024]:
            yield name, data


def load_manifest(out):
    path = os.path.join(out, MANIFEST)
    if not os.path.exists(path):
        return {"files": {}}
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def save_manifest(out, manifest):
    path = os.path.join(out, MANIFEST)
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    os.replace(path + ".tmp", path)


def free_path(out, name):
    """Never overwrite a file already in the folder: add (2), (3)... instead."""
    stem, ext = os.path.splitext(name)
    candidate, n = name, 2
    while os.path.exists(os.path.join(out, candidate)):
        candidate, n = f"{stem} ({n}){ext}", n + 1
    return candidate


def onedrive_links(msg):
    """OneDrive share links in the body, only for mail whose single sender is a club address."""
    senders = getattr(msg.get("From"), "addresses", ())
    if len(senders) != 1 or not CLUB_SENDER_RE.fullmatch(senders[0].addr_spec):
        return []
    links = []
    for part in msg.walk():
        if part.get_content_type() in ("text/plain", "text/html") and not part.get_filename():
            links += LINK_RE.findall(html.unescape(part.get_content()))
    return list(dict.fromkeys(links))


def zip_pdfs(path):
    """(file name, bytes) for the PDFs in a downloaded zip. Nothing is extracted by path."""
    with zipfile.ZipFile(path) as z:
        for info in z.infolist():
            if info.is_dir() or not info.filename.lower().endswith(".pdf") or info.file_size > MAX_PDF:
                continue
            data = z.read(info)
            if b"%PDF-" in data[:1024]:
                yield info.filename, data


def onedrive_pdfs(url):
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "folder.zip")
        run = subprocess.run(["node", os.path.join(HERE, "waivers-onedrive.js"), url, path],
                             capture_output=True, text=True, timeout=300)
        if run.returncode:
            raise RuntimeError(run.stderr.strip() or "OneDrive download failed")
        return list(zip_pdfs(path))


def process_message(raw, out, manifest, dry_run=False, fetch_link=onedrive_pdfs, problems=None, info=None):
    """Saves the new PDFs of one raw email. Returns the names saved (or that would be saved)."""
    msg = email.message_from_bytes(raw, policy=policy.default)
    subject = str(msg.get("Subject", ""))
    if not SUBJECT_RE.search(subject) or OWN_MAIL_RE.match(subject.strip()):
        return []
    try:
        date = parsedate_to_datetime(str(msg.get("Date"))).isoformat()
    except (TypeError, ValueError):
        date = ""
    found = list(pdf_attachments(msg))
    for url in onedrive_links(msg):
        if dry_run:
            print("OneDrive folder link in: " + subject + " (not opened in a dry run)")
            continue
        try:
            found += fetch_link(url)
        except Exception as e:  # an expired link must not stop the other emails
            print(f"problem with the OneDrive link in '{subject}': {e}")
            if problems is not None:
                problems.append(subject)
    if info is not None:
        info.update(waiver=True, date=date, pdfs=len(found), sender=str(msg.get("From", "")), subject=subject,
                    messageId=str(msg.get("Message-ID", "")).strip())
    if info is not None:
        info["digests"] = [hashlib.sha256(data).hexdigest() for _, data in found]
    saved = []
    for original, data in found:
        digest = hashlib.sha256(data).hexdigest()
        if digest in manifest["files"]:
            continue
        day = date[:10] or "undated"
        name = free_path(out, f"{day} {safe_name(original)}")
        if not dry_run:
            with open(os.path.join(out, name), "xb") as f:
                f.write(data)
        manifest["files"][digest] = {
            "file": name, "originalName": original, "subject": subject,
            "from": str(msg.get("From", "")), "date": date,
            "messageId": str(msg.get("Message-ID", "")), "upload": None,
        }
        if not dry_run:
            save_manifest(out, manifest)
        saved.append(name)
    return saved


def save_email(raw, out):
    """Keeps a copy of one email (.eml) in <out>\\Emails. Never overwrites; the same email is stored once."""
    folder = os.path.join(out, "Emails")
    os.makedirs(folder, exist_ok=True)
    msg = email.message_from_bytes(raw, policy=policy.default)
    try:
        stamp = parsedate_to_datetime(str(msg.get("Date"))).strftime("%Y-%m-%d %H%M")
    except (TypeError, ValueError):
        stamp = "undated"
    subject = os.path.splitext(safe_name(str(msg.get("Subject", "")), "email"))[0][:80]
    path = os.path.join(folder, f"{stamp} {subject} {hashlib.sha256(raw).hexdigest()[:8]}.eml")
    if not os.path.exists(path):
        with open(path, "xb") as f:
            f.write(raw)
    with open(path, "rb") as f:
        if f.read() != raw:
            raise RuntimeError("the saved copy of an email does not match it")
    return path


def find_folder(list_lines, wanted=COPY_FOLDER):
    """The quoted mailbox name from IMAP LIST lines whose last part is the wanted folder, or None."""
    for line in list_lines:
        m = re.search(r' "/" (.+)$', line.decode("ascii", "replace") if isinstance(line, bytes) else line)
        if m and m.group(1).strip('"').split("/")[-1].strip().lower() == wanted.lower():
            name = m.group(1).strip('"')
            return '"' + name + '"'
    return None


class MailboxCopier:
    """Puts a copy of an email into the membership mailbox's Insurance Waivers folder. Connects on first use; the same
    email (by Message-ID) is not added twice. Raises RuntimeError with a message safe to show on the website."""

    def __init__(self, connect=lambda: imaplib.IMAP4_SSL("imap.gmail.com", timeout=90), password_file=COPY_PASSWORD_FILE):
        self.connect, self.password_file, self.imap, self.folder, self.error = connect, password_file, None, None, None

    def _open(self):
        if not os.path.exists(self.password_file):
            raise RuntimeError("Missing the membership mailbox app password file (gmail-membership-app-password.local).")
        with open(self.password_file, encoding="utf-8-sig") as f:
            password = "".join(f.read().split())
        imap = self.connect()
        try:
            imap.login(COPY_ACCOUNT, password)
        except imaplib.IMAP4.error:
            raise RuntimeError("Gmail refused the membership mailbox sign-in. Check its app password file.")
        status, lines = imap.list()
        folder = find_folder(lines or []) if status == "OK" else None
        if not folder:
            raise RuntimeError("The Insurance Waivers folder was not found in the membership mailbox.")
        if imap.select(folder)[0] != "OK":
            raise RuntimeError("The Insurance Waivers folder in the membership mailbox could not be opened.")
        self.imap, self.folder = imap, folder

    def __call__(self, raw):
        if self.error:  # one sign-in problem is enough: do not retry it for every email
            raise RuntimeError(self.error)
        try:
            if self.imap is None:
                self._open()
        except RuntimeError as e:
            self.error = str(e)
            raise
        msg = email.message_from_bytes(raw, policy=policy.default)
        mid = str(msg.get("Message-ID", "")).strip()
        if re.fullmatch(r"<[^<>\"\\\s]+>", mid):
            status, data = self.imap.uid("SEARCH", "HEADER", "Message-ID", '"' + mid + '"')
            if status == "OK" and data and data[0]:
                return
        try:
            when = imaplib.Time2Internaldate(parsedate_to_datetime(str(msg.get("Date"))))
        except (TypeError, ValueError):
            when = None
        if self.imap.append(self.folder, None, when, raw)[0] != "OK":
            raise RuntimeError("An email could not be copied into the membership mailbox.")

    def close(self):
        if self.imap is not None:
            try:
                self.imap.logout()
            except Exception:
                pass


def waiver_members(manifest, digests):
    """Who the waiver forms of one email belong to, from the manifest: the members each form was added to (verified by the
    upload step). A form not added to anyone yet is listed by its file name as "waiting", since nothing matches it to a
    member until a person does."""
    out = []
    for digest in digests:
        entry = manifest["files"].get(digest)
        if not entry:
            continue
        names = [f"{u.get('name', '')} ({u.get('number', '')})" for u in (entry.get("upload") or []) if u.get("verified")]
        for item in names or ["waiting: " + entry.get("file", "")]:
            if item not in out:
                out.append(item)
    return out


def handle_message(raw, out, manifest, dry_run=False, trash=None, fetch_link=onedrive_pdfs, problems=None, copy=None,
                   copy_errors=None, meta=None):
    """One email from the search: save its PDFs, keep a copy of the email, and (when trash is given) move it to the
    Trash. Returns (names saved, "other" | "trashed" | "kept" | "trash-failed", email date)."""
    problems = [] if problems is None else problems
    info, mine = {}, []
    saved = process_message(raw, out, manifest, dry_run, fetch_link=fetch_link, problems=mine, info=info)
    if meta is not None:
        meta.update(info)
        meta["members"] = waiver_members(manifest, info.get("digests", []))
    problems += mine
    if not info.get("waiver"):
        return saved, "other", ""
    if dry_run:
        return saved, "kept", info["date"]
    save_email(raw, out)  # the copy comes first: nothing is removed from Gmail unless it is on disk
    if copy is not None:
        try:
            copy(raw)
        except Exception as e:  # without the mailbox copy the original stays where it is
            if copy_errors is not None:
                copy_errors.append(str(e) if isinstance(e, RuntimeError) else "An email could not be copied into the membership mailbox.")
            return saved, "kept", info["date"]
    if trash is None or mine or not info["pdfs"]:
        return saved, "kept", info["date"]
    return saved, "trashed" if trash() else "trash-failed", info["date"]


def process_all(imap, uids, out, manifest, dry_run, trashing, copier, fetch_link=onedrive_pdfs):
    """Every found email, one at a time and independently: one that fails (cannot be read, saved or moved) is counted and
    left in the Inbox, and the rest are still processed. Returns (new PDFs, outcomes, OneDrive problems, copy errors,
    emails that failed)."""
    total, outcome, problems, copy_errors, failed = 0, {}, [], [], 0
    for uid in uids:
        try:
            status, parts = imap.uid("FETCH", uid, "(BODY.PEEK[])")
            if status != "OK" or not isinstance(parts[0], tuple):
                raise RuntimeError("could not be read")
            # Gmail: adding the \\Trash label moves the message to the Trash (kept there about 30 days).
            move = (lambda u=uid: imap.uid("STORE", u, "+X-GM-LABELS", "(\\Trash)")[0] == "OK") if trashing else None
            meta = {}
            names, what, date = handle_message(parts[0][1], out, manifest, dry_run, move, fetch_link=fetch_link,
                                               problems=problems, copy=copier, copy_errors=copy_errors, meta=meta)
        except Exception as e:  # printed for the person at the computer; the website only gets the count
            print(f"problem with message {uid.decode()}: {type(e).__name__}: {e}")
            failed += 1
            continue
        for name in names:
            print(("would save: " if dry_run else "saved: ") + name)
            total += 1
        if what != "other":
            print("found: " + (date or "undated"))
            print("email: " + json.dumps({"date": date, "from": meta.get("sender", "")[:200], "subject": meta.get("subject", "")[:200],
                                          "messageId": meta.get("messageId", "")[:250],
                                          "members": [x[:120] for x in meta.get("members", [])[:20]]}))
            outcome[what] = outcome.get(what, 0) + 1
    return total, outcome, problems, copy_errors, failed


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", default=DEFAULT_OUT)
    ap.add_argument("--dry-run", action="store_true", help="list what would be saved; write nothing")
    ap.add_argument("--trash", action="store_true", help="after copying each waiver email, move it to the Gmail Trash")
    args = ap.parse_args()

    if not os.path.exists(PASSWORD_FILE):
        sys.exit(f"Missing {PASSWORD_FILE}\nCreate a Google app password for {ACCOUNT} and save it in that file.")
    with open(PASSWORD_FILE, encoding="utf-8-sig") as f:
        password = "".join(f.read().split())
    os.makedirs(args.out, exist_ok=True)
    manifest = load_manifest(args.out)

    copier = MailboxCopier()
    imap = imaplib.IMAP4_SSL("imap.gmail.com", timeout=90)
    try:
        try:
            imap.login(ACCOUNT, password)
        except imaplib.IMAP4.error:
            sys.exit("Gmail refused the sign-in. Check the app password file.")
        trashing = args.trash and not args.dry_run
        status, _ = imap.select("INBOX", readonly=not trashing)  # owner's rule: the Inbox only
        if status != "OK":
            sys.exit("Could not open the mailbox.")
        status, data = imap.uid("SEARCH", "X-GM-RAW",
                                '"subject:(waiver OR waivers) -subject:\\"insurance waiver job\\" -subject:\\"waiting for review\\""')
        if status != "OK":
            sys.exit("Gmail search failed.")
        uids = data[0].split()
        print(f"{len(uids)} email(s) in the Inbox with Waiver/Waivers in the subject.")
        total, outcome, problems, copy_errors, failed = process_all(
            imap, uids, args.out, manifest, args.dry_run, trashing, copier if trashing else None)
        print(f"{total} new PDF(s). Output folder: {args.out}")
        print(f"{outcome.get('trashed', 0)} email(s) moved to Trash.")
        print(f"{outcome.get('kept', 0)} email(s) left in the Inbox.")
        if copy_errors:
            sys.exit(copy_errors[0])
        if outcome.get("trash-failed"):
            sys.exit(f"{outcome['trash-failed']} email(s) could not be moved to Trash.")
        if problems:
            sys.exit(f"{len(problems)} OneDrive link(s) could not be downloaded.")
        if failed:
            sys.exit(f"{failed} email(s) could not be processed and stay in the Inbox.")
    finally:
        copier.close()
        try:
            imap.logout()
        except Exception:
            pass


if __name__ == "__main__":
    main()
