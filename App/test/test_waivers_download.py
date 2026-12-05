"""python -m unittest discover -s App/test -p "test_*.py"  (synthetic mail only)"""
import os
import sys
import tempfile
import unittest
from email.message import EmailMessage

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "sync"))
import waivers_download as w


def mail(subject, name="Jane Doe Waiver.pdf", data=b"%PDF-1.4 synthetic"):
    m = EmailMessage()
    m["Subject"], m["From"], m["Date"] = subject, "jane@example.test", "Tue, 01 Dec 2026 10:00:00 -0500"
    m.set_content("hello")
    m.add_attachment(data, maintype="application", subtype="pdf", filename=name)
    return m.as_bytes()


class Waivers(unittest.TestCase):
    def test_saves_once(self):
        with tempfile.TemporaryDirectory() as out:
            man = {"files": {}}
            self.assertEqual(w.process_message(mail("Insurance Waivers"), out, man), ["2026-12-01 Jane Doe Waiver.pdf"])
            self.assertEqual(w.process_message(mail("Fwd: waiver"), out, w.load_manifest(out)), [])

    def test_same_name_different_content_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as out:
            man = {"files": {}}
            w.process_message(mail("Waiver"), out, man)
            self.assertEqual(w.process_message(mail("Waiver", data=b"%PDF-1.4 other"), out, man),
                             ["2026-12-01 Jane Doe Waiver (2).pdf"])

    def test_skips_other_subjects_and_non_pdfs(self):
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(w.process_message(mail("Waived fees"), out, {"files": {}}), [])
            self.assertEqual(w.process_message(mail("Waiver", data=b"MZ not a pdf"), out, {"files": {}}), [])

    def test_dry_run_writes_nothing(self):
        with tempfile.TemporaryDirectory() as out:
            w.process_message(mail("Waiver"), out, {"files": {}}, dry_run=True)
            self.assertEqual(os.listdir(out), [])

    def test_onedrive_links_only_from_club_senders(self):
        def linked(sender):
            m = EmailMessage()
            m["Subject"], m["From"], m["Date"] = "Insurance Waivers", sender, "Sat, 05 Dec 2026 10:00:00 -0500"
            m.set_content("folder https://1drv.ms/f/c/abc?e=1")
            return m.as_bytes()
        fetch = lambda url: [("Doe J Waiver.pdf", b"%PDF-1.4 linked")]
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(w.process_message(linked("x@example.test"), out, {"files": {}}, fetch_link=fetch), [])
            self.assertEqual(w.process_message(linked("ETCC <etccwebsite.webmanager@gmail.com>"), out, {"files": {}},
                                               fetch_link=fetch), ["2026-12-05 Doe J Waiver.pdf"])

    def test_copies_the_email_before_trashing_it(self):
        with tempfile.TemporaryDirectory() as out:
            raw, seen = mail("Waiver"), []
            move = lambda: seen.append(len(os.listdir(os.path.join(out, "Emails")))) or True
            _, what, date = w.handle_message(raw, out, {"files": {}}, trash=move)
            self.assertEqual((what, seen, date[:10]), ("trashed", [1], "2026-12-01"))
            name = os.listdir(os.path.join(out, "Emails"))[0]
            with open(os.path.join(out, "Emails", name), "rb") as f:
                self.assertEqual(f.read(), raw)

    def test_keeps_emails_it_got_no_pdf_from(self):
        def boom():
            raise AssertionError("must not be trashed")
        def expired(url):
            raise RuntimeError("expired")
        m = EmailMessage()
        m["Subject"], m["From"], m["Date"] = "Waiver", "etccwebsite.webmanager@gmail.com", "Sat, 05 Dec 2026 10:00:00 -0500"
        m.set_content("https://1drv.ms/f/c/abc?e=1")
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(w.handle_message(mail("Waiver", data=b"MZ no"), out, {"files": {}}, trash=boom)[1], "kept")
            self.assertEqual(w.handle_message(m.as_bytes(), out, {"files": {}}, trash=boom, fetch_link=expired)[1], "kept")
            self.assertEqual(w.handle_message(mail("Hello"), out, {"files": {}}, trash=boom)[1], "other")
            self.assertEqual(w.handle_message(mail("Waiver"), out, {"files": {}}, trash=None)[1], "kept")

    def test_dry_run_never_trashes(self):
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(w.handle_message(mail("Waiver"), out, {"files": {}}, dry_run=True, trash=lambda: 1 / 0)[1], "kept")
            self.assertEqual(os.listdir(out), [])

    def test_copies_to_the_membership_folder_before_trashing(self):
        calls = []

        class Box:
            def login(self, user, password): calls.append(user)
            def list(self): return "OK", [b'(\\HasNoChildren) "/" "INBOX"', b'(\\HasNoChildren) "/" "Members/Insurance Waivers"']
            def select(self, folder): return "OK", []
            def uid(self, *a): return "OK", [b""]
            def append(self, folder, flags, when, raw): calls.append(folder); return "OK", []
            def logout(self): pass

        with tempfile.TemporaryDirectory() as out:
            pw = os.path.join(out, "pw")
            with open(pw, "w") as f:
                f.write("abcd")
            copier = w.MailboxCopier(connect=Box, password_file=pw)
            what = w.handle_message(mail("Waiver"), out, {"files": {}}, copy=copier, trash=lambda: calls.append("trash") or True)[1]
            self.assertEqual((what, calls), ("trashed", [w.COPY_ACCOUNT, '"Members/Insurance Waivers"', "trash"]))

    def test_nothing_is_trashed_when_the_membership_copy_fails(self):
        with tempfile.TemporaryDirectory() as out:
            errors = []
            copier = w.MailboxCopier(password_file=os.path.join(out, "missing"))
            what = w.handle_message(mail("Waiver"), out, {"files": {}}, copy=copier, copy_errors=errors, trash=lambda: 1 / 0)[1]
            self.assertEqual(what, "kept")
            self.assertIn("gmail-membership-app-password.local", errors[0])
            self.assertIsNone(w.find_folder([b'(\\X) "/" "Members"']))

    def test_ignores_the_websites_own_mail_about_the_job(self):
        with tempfile.TemporaryDirectory() as out:
            for subject in ("Insurance waiver job: succeeded", "Insurance waiver job: FAILED", "3 new insurance waivers are waiting for review"):
                self.assertEqual(w.handle_message(mail(subject), out, {"files": {}}, trash=lambda: 1 / 0)[1], "other")
            self.assertEqual(w.handle_message(mail("WAIVERS"), out, {"files": {}}, trash=lambda: True)[1], "trashed")

    def test_processes_every_email_even_when_one_fails(self):
        mails = {b"1": mail("Waiver", "A.pdf", b"%PDF-1.4 a"), b"2": None, b"3": mail("WAIVERS", "C.pdf", b"%PDF-1.4 c"),
                 b"4": mail("waivers", "D.pdf", b"%PDF-1.4 d")}
        trashed, copied = [], []

        class Box:
            def uid(self, cmd, uid, *a):
                if cmd == "STORE":
                    trashed.append(uid)
                    return "OK", []
                if mails[uid] is None:
                    raise OSError("connection hiccup")
                return "OK", [(b"x", mails[uid])]

        with tempfile.TemporaryDirectory() as out:
            total, outcome, problems, copy_errors, failed = w.process_all(Box(), list(mails), out, {"files": {}}, False, True, copied.append)
            self.assertEqual((total, outcome, failed), (3, {"trashed": 3}, 1))
            self.assertEqual((trashed, len(copied), len(os.listdir(os.path.join(out, "Emails")))), ([b"1", b"3", b"4"], 3, 3))

    def test_names_the_members_a_form_was_added_to(self):
        man = {"files": {"a": {"file": "x.pdf", "upload": [{"number": "100", "name": "Jane Test", "verified": True},
                                                          {"number": "101", "name": "Joe Test", "verified": False}]},
                         "b": {"file": "y.pdf", "upload": None}}}
        self.assertEqual(w.waiver_members(man, ["a", "b", "zzz"]), ["Jane Test (100)", "waiting: y.pdf"])
        with tempfile.TemporaryDirectory() as out:
            meta = {}
            w.handle_message(mail("Waiver"), out, {"files": {}}, meta=meta)
            self.assertEqual(meta["members"], ["waiting: 2026-12-01 Jane Doe Waiver.pdf"])

    def test_unsafe_names(self):
        self.assertEqual(w.safe_name("..\\..\\evil.pdf"), "evil.pdf")
        self.assertEqual(w.safe_name("a:b?.exe"), "a_b_.exe.pdf")
        self.assertEqual(w.safe_name("CON.pdf"), "_CON.pdf")


if __name__ == "__main__":
    unittest.main()
