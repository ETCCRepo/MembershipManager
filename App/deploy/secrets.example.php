<?php
// Copy this file to secrets.php (gitignored) and fill in the real value.
// $PASSWORD_HASH: generate with
//   openssl passwd -6 -salt "$(openssl rand -hex 8)" 'the-actual-password'
// Left empty, every login attempt is rejected.
$PASSWORD_HASH = '';

// ---- "Forgot password" emails (same settings as the Car Show app's secrets.php). A mailbox created in Hostinger
// hPanel > Emails works: port 465 is implicit TLS, 587 is STARTTLS. Without these the Forgot password pages cannot send.
$SMTP_HOST = 'smtp.hostinger.com';
$SMTP_PORT = 465;
$SMTP_USER = 'replace-with-real-mailbox@etccapps.com';
$SMTP_PASS = 'replace-with-real-mailbox-password';
$SMTP_FROM = 'replace-with-real-mailbox@etccapps.com';
// Optional: who receives the reset links (default etccwebsite.webmanager@gmail.com).
// $RECOVERY_EMAIL = 'etccwebsite.webmanager@gmail.com';

// $SSO_SHARED_KEY: lets OTHER club websites (CarShow, SilentAuctionManager, VetteFest, ...) verify a member
// access link's token by calling this site's sso-verify.php, without sharing this site's data files. Generate
// one with:
//   php -r "echo bin2hex(random_bytes(32)), \"\n\";"
// Put the SAME value in each other site's secrets.php under the same name. Changing it here breaks every other
// site's calls until they are updated too.
// $SSO_SHARED_KEY = '';

// $REEDER_LINK_KEY: optional. When set, reeder-optin.php?member=NUMBER only recognises the member if the link also
// carries &k=THIS_KEY. Put the full link (with the key) only on the members-only ETCC page, so the public cannot look
// up members by number. Leave unset to accept ?member=NUMBER alone.
// $REEDER_LINK_KEY = '';
