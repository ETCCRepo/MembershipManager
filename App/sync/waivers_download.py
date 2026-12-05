"""Download the PDF attachments of "Waiver"/"Waivers" emails in the club webmaster Gmail Inbox.

    python App/sync/waivers_download.py [--dry-run] [--out "Z:\\Backup\\ETCC\\Insurance Waivers"]

Read-only on Gmail: the mailbox is opened read-only and messages are fetched with BODY.PEEK, so nothing is
marked read, moved or deleted. Needs a Google app password in App/sync/gmail-app-password.local (git-ignored;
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
SUBJECT_RE = re.compile(r"\bwaivers?\b", re.IGNORECASE)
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


def process_message(raw, out, manifest, dry_run=False, fetch_link=onedrive_pdfs, problems=None):
    """Saves the new PDFs of one raw email. Returns the names saved (or that would be saved)."""
    msg = email.message_from_bytes(raw, policy=policy.default)
    subject = str(msg.get("Subject", ""))
    if not SUBJECT_RE.search(subject):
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


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--out", default=DEFAULT_OUT)
    ap.add_argument("--dry-run", action="store_true", help="list what would be saved; write nothing")
    args = ap.parse_args()

    if not os.path.exists(PASSWORD_FILE):
        sys.exit(f"Missing {PASSWORD_FILE}\nCreate a Google app password for {ACCOUNT} and save it in that file.")
    with open(PASSWORD_FILE, encoding="utf-8-sig") as f:
        password = "".join(f.read().split())
    os.makedirs(args.out, exist_ok=True)
    manifest = load_manifest(args.out)

    imap = imaplib.IMAP4_SSL("imap.gmail.com", timeout=90)
    try:
        try:
            imap.login(ACCOUNT, password)
        except imaplib.IMAP4.error:
            sys.exit("Gmail refused the sign-in. Check the app password file.")
        status, _ = imap.select("INBOX", readonly=True)  # owner's rule: the Inbox only
        if status != "OK":
            sys.exit("Could not open the mailbox.")
        status, data = imap.uid("SEARCH", "X-GM-RAW", '"subject:(waiver OR waivers)"')
        if status != "OK":
            sys.exit("Gmail search failed.")
        uids = data[0].split()
        print(f"{len(uids)} email(s) in the Inbox with Waiver/Waivers in the subject.")
        total, problems = 0, []
        for uid in uids:
            status, parts = imap.uid("FETCH", uid, "(BODY.PEEK[])")
            if status != "OK" or not isinstance(parts[0], tuple):
                sys.exit(f"Could not read message {uid.decode()}.")
            for name in process_message(parts[0][1], args.out, manifest, args.dry_run, problems=problems):
                print(("would save: " if args.dry_run else "saved: ") + name)
                total += 1
        print(f"{total} new PDF(s). Output folder: {args.out}")
        if problems:
            sys.exit(f"{len(problems)} OneDrive link(s) could not be downloaded.")
    finally:
        try:
            imap.logout()
        except Exception:
            pass


if __name__ == "__main__":
    main()
