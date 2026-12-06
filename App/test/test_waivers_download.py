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

    def test_copies_the_email_to_disk_before_filing_it(self):
        with tempfile.TemporaryDirectory() as out:
            raw, seen = mail("Waiver"), []
            move = lambda: seen.append(len(os.listdir(os.path.join(out, "Emails")))) or True
            _, what, date = w.handle_message(raw, out, {"files": {}}, file_away=move)
            self.assertEqual((what, seen, date[:10]), ("filed", [1], "2026-12-01"))
            name = os.listdir(os.path.join(out, "Emails"))[0]
            with open(os.path.join(out, "Emails", name), "rb") as f:
                self.assertEqual(f.read(), raw)

    def test_a_failed_link_stays_in_the_inbox_but_a_plain_email_is_filed(self):
        def boom():
            raise AssertionError("must not be moved")
        def expired(url):
            raise RuntimeError("expired")
        m = EmailMessage()
        m["Subject"], m["From"], m["Date"] = "Waiver", "etccwebsite.membership@gmail.com", "Sat, 05 Dec 2026 10:00:00 -0500"
        m.set_content("https://1drv.ms/f/c/abc?e=1")
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(w.handle_message(m.as_bytes(), out, {"files": {}}, file_away=boom, fetch_link=expired)[1], "kept")
            self.assertEqual(w.handle_message(mail("Waiver", data=b"MZ no"), out, {"files": {}}, file_away=lambda: True)[1], "filed")
            self.assertEqual(w.handle_message(mail("Hello"), out, {"files": {}}, file_away=boom)[1], "other")
            self.assertEqual(w.handle_message(mail("Waiver"), out, {"files": {}})[1], "kept")

    def test_dry_run_moves_nothing(self):
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(w.handle_message(mail("Waiver"), out, {"files": {}}, dry_run=True, file_away=lambda: 1 / 0)[1], "kept")
            self.assertEqual(os.listdir(out), [])

    def test_reads_the_membership_mailbox_and_finds_its_folder(self):
        self.assertEqual(w.ACCOUNT, "etccwebsite.membership@gmail.com")
        self.assertTrue(w.PASSWORD_FILE.endswith("gmail-membership-app-password.local"))
        self.assertEqual(w.find_folder([b'(\\HasNoChildren) "/" "INBOX"', b'(\\HasNoChildren) "/" "Members/Insurance Waivers"']), '"Members/Insurance Waivers"')
        self.assertIsNone(w.find_folder([b'(\\X) "/" "Members"']))

    def notice(self, sender, subject="Robert Sages invited you to access a folder", text="ETCC 2027 Renewal Waiver Form Updated Share https://1drv.ms/f/s!abc123"):
        m = EmailMessage()
        m["Subject"], m["From"], m["Date"] = subject, sender, "Sun, 06 Dec 2026 08:28:07 -0500"
        m.set_content(text)
        return m.as_bytes()

    def test_a_waiver_in_the_text_of_a_onedrive_notice_counts_when_the_sender_is_trusted(self):
        pdf = ("Form.pdf", b"%PDF-1.4 from onedrive")
        calls = []
        def fetch(url):
            calls.append(url)
            return [pdf]
        raw = self.notice("Robert Sages <robert@example.org>")
        for trusted, expect in (([], 0), (["robert@example.org"], 1), (["example.org"], 1), (["other.org"], 0)):
            w.TRUSTED_SENDERS[:] = trusted
            calls.clear()
            with tempfile.TemporaryDirectory() as out:
                info = {}
                names = w.process_message(raw, out, {"files": {}}, fetch_link=fetch, info=info)
                self.assertEqual((len(calls), len(names), bool(info.get("waiver"))), (expect, expect, bool(expect)), trusted)
        w.TRUSTED_SENDERS[:] = []

    def test_club_senders_are_always_trusted_and_a_passing_mention_is_not_a_waiver_email(self):
        w.TRUSTED_SENDERS[:] = []
        self.assertTrue(w.trusted_sender("etccwebsite.treasurer@gmail.com"))
        self.assertFalse(w.trusted_sender("robert@example.org"))
        with tempfile.TemporaryDirectory() as out:
            info = {}
            self.assertEqual(w.process_message(self.notice("Pat <pat@example.org>", "Lunch", "I will bring the waiver tomorrow"), out, {"files": {}}, info=info), [])
            self.assertFalse(info.get("waiver"))

    def test_scan_folders_inbox_and_the_junk_folder(self):
        lines = [br'(\HasNoChildren) "/" "INBOX"', br'(\HasNoChildren \Junk) "/" "[Gmail]/Spam"', br'(\HasNoChildren) "/" "Insurance Waivers"']
        self.assertEqual(w.DEFAULT_SCAN, ["Inbox", "Junk Mail"])
        self.assertEqual([w.scan_folder(lines, n) for n in ("Inbox", "inbox", "Junk Mail", "Junk Email", "Spam")],
                         ['"INBOX"', '"INBOX"', '"[Gmail]/Spam"', '"[Gmail]/Spam"', '"[Gmail]/Spam"'])
        self.assertEqual(w.scan_folder(lines, "Insurance Waivers"), '"Insurance Waivers"')
        self.assertIsNone(w.scan_folder(lines, "Nowhere"))
        self.assertIsNone(w.scan_folder([br'(\HasNoChildren) "/" "INBOX"'], "Junk Mail"))

    def test_ignores_the_websites_own_mail_about_the_job(self):
        with tempfile.TemporaryDirectory() as out:
            for subject in ("Insurance waiver job: succeeded", "Insurance waiver job: FAILED", "Insurance waivers: succeeded", "3 new insurance waivers are waiting for review"):
                self.assertEqual(w.handle_message(mail(subject), out, {"files": {}}, file_away=lambda: 1 / 0)[1], "other")
            self.assertEqual(w.handle_message(mail("WAIVERS"), out, {"files": {}}, file_away=lambda: True)[1], "filed")

    def test_processes_every_email_even_when_one_fails(self):
        mails = {b"1": mail("Waiver", "A.pdf", b"%PDF-1.4 a"), b"2": None, b"3": mail("WAIVERS", "C.pdf", b"%PDF-1.4 c"),
                 b"4": mail("waivers", "D.pdf", b"%PDF-1.4 d")}
        moved = []

        class Box:
            def uid(self, cmd, uid, *a):
                if cmd == "MOVE":
                    moved.append(uid)
                    return "OK", []
                if mails[uid] is None:
                    raise OSError("connection hiccup")
                return "OK", [(b"x", mails[uid])]

        with tempfile.TemporaryDirectory() as out:
            total, outcome, problems, failed, no_pdf = w.process_all(Box(), list(mails), out, {"files": {}}, False, '"Insurance Waivers"')
            self.assertEqual((total, outcome, failed, no_pdf), (3, {"filed": 3}, 1, 0))
            self.assertEqual((moved, len(os.listdir(os.path.join(out, "Emails")))), ([b"1", b"3", b"4"], 3))

    def test_names_the_members_a_form_was_added_to(self):
        man = {"files": {"a": {"file": "x.pdf", "upload": [{"number": "100", "name": "Jane Test", "verified": True},
                                                          {"number": "101", "name": "Joe Test", "verified": False}]},
                         "b": {"file": "y.pdf", "upload": None}}}
        self.assertEqual(w.waiver_members(man, ["a", "b", "zzz"]), ["Jane Test (100)", "waiting: y.pdf"])
        with tempfile.TemporaryDirectory() as out:
            meta = {}
            w.handle_message(mail("Waiver"), out, {"files": {}}, meta=meta)
            self.assertEqual(meta["members"], ["waiting: 2026-12-01 Jane Doe Waiver.pdf"])

    def test_each_mailbox_has_its_own_password_file_and_any_folder_can_be_chosen(self):
        self.assertEqual(w.password_file_for("ETCCwebsite.Membership@gmail.com"), w.PASSWORD_FILE)
        self.assertTrue(w.password_file_for("etccwebsite.webmanager@gmail.com").endswith("gmail-app-password.local"))
        self.assertEqual(os.path.dirname(w.password_file_for("..%2f..%2fx@gmail.com")), w.HERE)
        lines = [b'(\\X) "/" "Members/Forms"']
        self.assertEqual((w.find_folder(lines, "members/forms"), w.find_folder(lines, "Forms"), w.find_folder(lines, "Other")), ('"Members/Forms"', '"Members/Forms"', None))

    def test_view_email_text_hides_card_numbers_and_lists_attachments_by_name(self):
        m = EmailMessage()
        m["Subject"] = "Waiver"
        m.set_content("Hello\nCard 4111 1111 1111 1111 thanks, phone 865-555-0100")
        m.add_attachment(b"%PDF-1.4 x", maintype="application", subtype="pdf", filename="Form.pdf")
        text = w.email_text(m)
        self.assertIn("[number hidden]", text)
        self.assertNotIn("4111", text)
        self.assertIn("865-555-0100", text)
        self.assertEqual(w.attachment_names(m), ["Form.pdf"])
        h = EmailMessage()
        h.set_content("<p>Hi<br>there</p><style>x{}</style>", subtype="html")
        self.assertEqual(w.email_text(h).split(), ["Hi", "there"])

    def test_unsafe_names(self):
        self.assertEqual(w.safe_name("..\\..\\evil.pdf"), "evil.pdf")
        self.assertEqual(w.safe_name("a:b?.exe"), "a_b_.exe.pdf")
        self.assertEqual(w.safe_name("CON.pdf"), "_CON.pdf")


if __name__ == "__main__":
    unittest.main()
