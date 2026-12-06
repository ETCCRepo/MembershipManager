"""Process the "Waiver"/"Waivers" emails in the Inbox and Junk Mail folders (or the folders given with --scan) of the club membership mailbox, etccwebsite.membership@gmail.com
(owner's decision 2026-12-05: emails are only read from that mailbox).

    python App/sync/waivers_download.py [--dry-run] [--file] [--scan "Inbox" --scan "Junk Mail"] [--out "Z:\\Backup\\ETCC\\Insurance Waivers"]

For each email: its PDFs are saved to the output folder, a copy of the whole email is kept in the "Emails" folder inside
it, and with --file (what the scheduled job uses) the email is then moved from the folder it was found in into that mailbox's
"Insurance Waivers" folder. Nothing is deleted. An email whose OneDrive link failed stays where it was found to be tried again.
Without --file the mailbox is opened read-only and nothing on Gmail changes (messages are fetched with BODY.PEEK).
Needs a Google app password for the mailbox in App/sync/gmail-membership-app-password.local (git-ignored; the owner
types it in), one line holding the 16-character password.

Every saved PDF is recorded in waivers-manifest.json in the output folder, keyed by its SHA-256, so a re-run
only saves new files. The manifest is also where the ClubExpress upload step records which member got it.
A waiver email says so in its subject, or in its text when it also has a PDF or a OneDrive link. It may link a OneDrive
folder instead of attaching files. Those links are followed only in mail sent from a club address (etccwebsite.*@gmail.com,
which includes forwards) or from a sender listed with --trust (Admin -> Insurance waivers), using waivers-onedrive.js
(Node + Chrome).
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

ACCOUNT = "etccwebsite.membership@gmail.com"
DEFAULT_OUT = r"Z:\Backup\ETCC\Insurance Waivers"
HERE = os.path.dirname(os.path.abspath(__file__))
PASSWORD_FILE = os.path.join(HERE, "gmail-membership-app-password.local")
MANIFEST = "waivers-manifest.json"
FILE_FOLDER = "Insurance Waivers"  # where processed emails go; matched ignoring case, also as a sub-folder
SUBJECT_RE = re.compile(r"\bwaivers?\b", re.IGNORECASE)
# The website's own mail about this job also says "waiver" in its subject: never treat it as a waiver email.
OWN_MAIL_RE = re.compile(r"^(Insurance (waiver job|waivers): (succeeded|FAILED)|\d+ new insurance waivers? (is|are) waiting for review)$")
CLUB_SENDER_RE = re.compile(r"etccwebsite\.[a-z]+@gmail\.com", re.IGNORECASE)
LINK_RE = re.compile(r"""https://1drv\.ms/[^\s"'<>]+""")
MAX_PDF = 25 * 1024 * 1024
MAX_BODY = 4000  # characters of an email's text shown in Admin
CARDLIKE_RE = re.compile(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)")  # 13-19 digits: possibly a payment card


def email_text(msg):
    """The readable text of one email for the website's "View email" window: plain text (or the HTML with its tags
    removed), long digit runs hidden, cut to MAX_BODY. Attachments are listed by name only; their contents never leave
    this computer."""
    try:
        part = msg.get_body(preferencelist=("plain", "html"))
        text = part.get_content() if part is not None else ""
        if part is not None and part.get_content_type() == "text/html":
            text = re.sub(r"(?is)<(script|style).*?</\1>", " ", text)
            text = re.sub(r"(?i)<br\s*/?>|</(p|div|tr|li)>", "\n", text)
            text = html.unescape(re.sub(r"<[^>]+>", " ", text))
    except (LookupError, ValueError, KeyError):
        text = ""
    text = re.sub(r"[ \t\r]+", " ", text)
    text = re.sub(r"\n *(\n *)+", "\n\n", text).strip()
    return CARDLIKE_RE.sub("[number hidden]", text)[:MAX_BODY]


def attachment_names(msg):
    return [p.get_filename()[:150] for p in msg.walk() if not p.is_multipart() and p.get_filename()][:20]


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


TRUSTED_SENDERS = []  # extra addresses (or domains) whose OneDrive links may be opened; set from --trust in main()


def trusted_sender(addr):
    """A club address, or one the Admin screen lists (an exact address, or a domain such as example.org)."""
    addr = addr.strip().lower()
    return bool(CLUB_SENDER_RE.fullmatch(addr)) or addr in TRUSTED_SENDERS or addr.rpartition("@")[2] in TRUSTED_SENDERS


def onedrive_links(msg):
    """OneDrive share links in the body, only for mail whose single sender is a club address or a trusted sender."""
    senders = getattr(msg.get("From"), "addresses", ())
    if len(senders) != 1 or not trusted_sender(senders[0].addr_spec):
        return []
    return body_links(msg)


def body_links(msg):
    """Every OneDrive share link in the plain-text and HTML parts (whoever sent the mail)."""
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
    if OWN_MAIL_RE.match(subject.strip()):
        return []
    found = list(pdf_attachments(msg))
    # A waiver email says so in its subject, or, when it does not (a OneDrive "invited you to access a folder" notice), in
    # its text, and then it must also carry a PDF or a OneDrive link it may open (a trusted sender), so a passing mention,
    # or a link from a stranger, is not filed away. Such a stranger's link is only noted here, on this computer.
    if not SUBJECT_RE.search(subject) and not (SUBJECT_RE.search(email_text(msg)) and (found or onedrive_links(msg))):
        if SUBJECT_RE.search(email_text(msg)) and body_links(msg):
            print("ignored: a OneDrive link in mail from a sender that is not trusted (add it under Also open OneDrive links in email from): " + subject[:80] + " -- from " + ", ".join(a.addr_spec for a in getattr(msg.get("From"), "addresses", ())))
        return []
    try:
        date = parsedate_to_datetime(str(msg.get("Date"))).isoformat()
    except (TypeError, ValueError):
        date = ""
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
        info.update(body=email_text(msg), attachments=attachment_names(msg))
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


def password_file_for(account):
    """Each mailbox has its own app password file on this computer. The name comes only from the address's local part."""
    account = account.strip().lower()
    if account == ACCOUNT:
        return PASSWORD_FILE
    if account == "etccwebsite.webmanager@gmail.com":
        return os.path.join(HERE, "gmail-app-password.local")
    local = re.sub(r"[^a-z0-9._+-]", "", account.split("@")[0]).strip(".") or "mailbox"
    return os.path.join(HERE, f"gmail-{local}-app-password.local")


def is_own_mail(imap, uid):
    """True for the website's own mail about this job (it says "waiver" too). Only the subject line is fetched."""
    status, parts = imap.uid("FETCH", uid, "(BODY.PEEK[HEADER.FIELDS (SUBJECT)])")
    if status != "OK" or not isinstance(parts[0], tuple):
        return False
    subject = str(email.message_from_bytes(parts[0][1], policy=policy.default).get("Subject", ""))
    return bool(OWN_MAIL_RE.match(subject.strip()))


def find_folder(list_lines, wanted=FILE_FOLDER):
    """The quoted mailbox name from IMAP LIST lines that is the wanted folder (its full path or its last part), or None."""
    for line in list_lines:
        m = re.search(r' "/" (.+)$', line.decode("ascii", "replace") if isinstance(line, bytes) else line)
        if m and wanted.lower() in (m.group(1).strip('"').strip().lower(), m.group(1).strip('"').split("/")[-1].strip().lower()):
            name = m.group(1).strip('"')
            return '"' + name + '"'
    return None


DEFAULT_SCAN = ["Inbox", "Junk Mail"]
JUNK_NAMES = ("junk", "junk mail", "junk email", "junk e-mail", "spam")


def scan_folder(list_lines, name):
    """The quoted mailbox name of one folder to scan, or None when the mailbox has no such folder. "Inbox" is INBOX; any
    of the usual names for the junk folder finds Gmail's Spam folder by its \\Junk marker (its name is "[Gmail]/Spam");
    anything else is looked up by name like the filing folder."""
    wanted = name.strip()
    if wanted.lower() == "inbox":
        return '"INBOX"'
    if wanted.lower() in JUNK_NAMES:
        for line in list_lines:
            text = line.decode("ascii", "replace") if isinstance(line, bytes) else line
            m = re.search(r'^\((.*?)\) "/" (.+)$', text)
            if m and "\\junk" in m.group(1).lower():
                return '"' + m.group(2).strip('"') + '"'
    return find_folder(list_lines, wanted)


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


def waiver_links(manifest, digests):
    """For the result email: the saved PDF file name of each form of one email, and the ClubExpress member id (found by the
    upload step) of each member a form was added to, keyed by the same "Name (number)" text waiver_members gives."""
    files, profiles = [], {}
    for digest in digests:
        entry = manifest["files"].get(digest)
        if not entry:
            continue
        if entry.get("file") and entry["file"] not in files:
            files.append(entry["file"])
        for u in (entry.get("upload") or []):
            if u.get("verified") and str(u.get("memberId", "")).isdigit():
                profiles[f"{u.get('name', '')} ({u.get('number', '')})"] = str(u["memberId"])
    return files, profiles


def handle_message(raw, out, manifest, dry_run=False, file_away=None, fetch_link=onedrive_pdfs, problems=None, meta=None):
    """One email from the search: save its PDFs, keep a copy of the email, and (when file_away is given) move it into
    the Insurance Waivers folder. Returns (names saved, "other" | "filed" | "kept" | "file-failed", email date)."""
    problems = [] if problems is None else problems
    info, mine = {}, []
    saved = process_message(raw, out, manifest, dry_run, fetch_link=fetch_link, problems=mine, info=info)
    if meta is not None:
        meta.update(info)
        meta["members"] = waiver_members(manifest, info.get("digests", []))
        meta["files"], meta["profiles"] = waiver_links(manifest, info.get("digests", []))
    problems += mine
    if not info.get("waiver"):
        return saved, "other", ""
    if dry_run:
        return saved, "kept", info["date"]
    save_email(raw, out)  # the copy comes first: nothing leaves the Inbox unless it is on disk
    if file_away is None or mine:
        return saved, "kept", info["date"]
    return saved, "filed" if file_away() else "file-failed", info["date"]


def process_all(imap, uids, out, manifest, dry_run, folder, fetch_link=onedrive_pdfs):
    """Every found email, one at a time and independently: one that fails (cannot be read, saved or moved) is counted and
    left in the Inbox, and the rest are still processed. folder = where to file them, or None to leave them. Returns
    (new PDFs, outcomes, OneDrive problems, emails that failed, filed emails that had no PDF)."""
    total, outcome, problems, failed, no_pdf = 0, {}, [], 0, 0
    for uid in uids:
        try:
            status, parts = imap.uid("FETCH", uid, "(BODY.PEEK[])")
            if status != "OK" or not isinstance(parts[0], tuple):
                raise RuntimeError("could not be read")
            move = (lambda u=uid: imap.uid("MOVE", u, folder)[0] == "OK") if folder else None
            meta = {}
            names, what, date = handle_message(parts[0][1], out, manifest, dry_run, move, fetch_link=fetch_link,
                                               problems=problems, meta=meta)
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
                                          "members": [x[:120] for x in meta.get("members", [])[:20]],
                                          "body": meta.get("body", ""), "attachments": meta.get("attachments", []),
                                          "files": meta.get("files", [])[:20], "profiles": meta.get("profiles", {})}))
            outcome[what] = outcome.get(what, 0) + 1
            if what == "filed" and not meta.get("pdfs"):
                no_pdf += 1
    return total, outcome, problems, failed, no_pdf


def describe_saved(out):
    """The "email: {...}" line for every saved .eml copy, for filling in history rows (waivers-backfill.js). Reads only
    this computer's files."""
    folder = os.path.join(out, "Emails")
    lines = []
    for name in sorted(os.listdir(folder) if os.path.isdir(folder) else []):
        if not name.lower().endswith(".eml"):
            continue
        with open(os.path.join(folder, name), "rb") as f:
            msg = email.message_from_bytes(f.read(), policy=policy.default)
        lines.append("email: " + json.dumps({"date": "", "from": str(msg.get("From", ""))[:200], "subject": str(msg.get("Subject", ""))[:200],
                                            "messageId": str(msg.get("Message-ID", "")).strip()[:250], "members": [],
                                            "body": email_text(msg), "attachments": attachment_names(msg)}))
    return lines


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", default=DEFAULT_OUT)
    ap.add_argument("--dry-run", action="store_true", help="list what would be saved; write nothing")
    ap.add_argument("--file", action="store_true", help="move each processed waiver email into the filing folder")
    ap.add_argument("--account", default=ACCOUNT, help="the Gmail mailbox whose Inbox is read")
    ap.add_argument("--folder", default=FILE_FOLDER, help="the folder in that mailbox the emails are moved to")
    ap.add_argument("--trust", action="append", help="an extra sender address or domain whose OneDrive links may be opened (repeat for more)")
    ap.add_argument("--scan", action="append", help="a folder to look for waiver emails in (repeat for more; default: Inbox and Junk Mail)")
    ap.add_argument("--describe-saved", action="store_true", help="print the saved email copies; touches no mailbox")
    args = ap.parse_args()

    if args.describe_saved:
        print("\n".join(describe_saved(args.out)))
        return

    TRUSTED_SENDERS[:] = [t.strip().lower() for t in (args.trust or []) if t.strip()]
    account, wanted = args.account.strip().lower(), args.folder.strip() or FILE_FOLDER
    if not re.fullmatch(r"[^@\s]+@[^@\s]+", account):
        sys.exit("The chosen mailbox address is not valid.")
    label = "membership mailbox" if account == ACCOUNT else "chosen mailbox"
    password_file = password_file_for(account)
    if not os.path.exists(password_file):
        sys.exit(f"Missing the {label} app password file ({os.path.basename(password_file)}).")
    with open(password_file, encoding="utf-8-sig") as f:
        password = "".join(f.read().split())
    os.makedirs(args.out, exist_ok=True)
    manifest = load_manifest(args.out)

    imap = imaplib.IMAP4_SSL("imap.gmail.com", timeout=90)
    try:
        try:
            imap.login(account, password)
        except imaplib.IMAP4.error:
            sys.exit(f"Gmail refused the {label} sign-in. Check its app password file.")
        filing = args.file and not args.dry_run
        status, lines = imap.list()
        lines = lines or [] if status == "OK" else []
        folder = None
        if filing:
            folder = find_folder(lines, wanted)
            if not folder:
                sys.exit(f"The {wanted} folder was not found in the {label}.")
        # The folders to look in (Admin -> Insurance waivers). All must exist: a missing one would hide emails.
        scan = []
        for name in [n.strip() for n in (args.scan or DEFAULT_SCAN) if n.strip()] or DEFAULT_SCAN:
            found = None if re.search(r'["\\\\]', name) else scan_folder(lines, name)
            if not found:
                sys.exit(f"The {name} folder to scan was not found in the {label}.")
            if found not in [f for _, f in scan] and found != folder:
                scan.append((name, found))
        total, outcome, problems, failed, no_pdf, found_count = 0, {}, [], 0, 0, 0
        for name, mailbox in scan:
            status, _ = imap.select(mailbox, readonly=not filing)
            if status != "OK":
                sys.exit("Could not open the mailbox.")
            status, data = imap.uid("SEARCH", "X-GM-RAW", '"waiver OR waivers"')  # subject or text; process_message decides
            if status != "OK":
                sys.exit("Gmail search failed.")
            uids = [u for u in data[0].split() if not is_own_mail(imap, u)]
            found_count += len(uids)
            one = process_all(imap, uids, args.out, manifest, args.dry_run, folder)
            total += one[0]
            for k, v in one[1].items():
                outcome[k] = outcome.get(k, 0) + v
            problems += one[2]
            failed += one[3]
            no_pdf += one[4]
        print(f"{found_count} email(s) in the scanned folders ({', '.join(n for n, _ in scan)}) that mention Waiver/Waivers.")
        print(f"{total} new PDF(s). Output folder: {args.out}")
        print(f"{outcome.get('filed', 0)} email(s) filed in the folder.")
        print(f"{no_pdf} filed email(s) had no waiver PDF.")
        print(f"{outcome.get('kept', 0)} email(s) left where they were found.")
        if outcome.get("file-failed"):
            sys.exit(f"{outcome['file-failed']} email(s) could not be moved to the filing folder.")
        if problems:
            sys.exit(f"{len(problems)} OneDrive link(s) could not be downloaded.")
        if failed:
            sys.exit(f"{failed} email(s) could not be processed and stay in the Inbox.")
    finally:
        try:
            imap.logout()
        except Exception:
            pass


if __name__ == "__main__":
    main()
