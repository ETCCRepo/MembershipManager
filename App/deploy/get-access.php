<?php
// Public self-service page: the ONE plain link placed anywhere members would see it (a ClubExpress page,
// an email footer, ...). It never carries a name or token -- a member picks which permission they want and
// enters their email; the server checks that email against that permission's approved list (Developer ->
// Permissions, tracked by member number) and, if approved, emails a one-time sign-in link to that address only.
// See lib.php's membership_permission_* and membership_access_* functions, and the Member Permission Workflow
// document for the full design.
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
@include __DIR__ . '/secrets.php';
require __DIR__ . '/lib.php';
require __DIR__ . '/mailer.php';

$h = function ($s) { return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); };
$ip = (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown');
$result = null; // 'declined' | 'sent' | null (show the form)
$errors = [];
$permissions = membership_permissions();

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $wait = membership_login_lockout_remaining('getaccess:' . $ip);
    if ($wait > 0) {
        $errors[] = 'Too many attempts from this connection. Try again in ' . (int)ceil($wait / 60) . ' minute(s).';
    } else {
        $permission = (string)($_POST['permission'] ?? '');
        $email = trim((string)($_POST['email'] ?? ''));
        if (!isset($permissions[$permission])) {
            $errors[] = 'Choose what you need access to.';
        } elseif (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $errors[] = 'Enter a valid email address.';
        } else {
            // A couple can share one household email; check every roster row that uses it and grant access for
            // whichever one (if any) is actually approved -- not just whichever happened to be listed first.
            $member = null;
            foreach (membership_members_by_email($email) as $m) {
                if (membership_permission_check($permission, $m['memberNumber'] ?? '')) { $member = $m; break; }
            }
            $approved = $member !== null;
            // History: every form submission, with the member's name when the email is on the roster (else the email).
            $reqWho = $member ? trim(($member['firstName'] ?? '') . ' ' . ($member['lastName'] ?? '')) : '';
            if ($reqWho === '') { $any = membership_members_by_email($email); $reqWho = $any ? trim(($any[0]['firstName'] ?? '') . ' ' . ($any[0]['lastName'] ?? '')) : ''; }
            membership_access_log($permission, $reqWho !== '' ? $reqWho : $email, 'Request form (' . $email . ') - ' . ($member !== null ? 'approved' : 'not approved'), 'Link requested');
            membership_login_record('getaccess:' . $ip, $approved);
            if (!$approved) {
                $result = 'declined';
            } else {
                $resendWait = membership_access_request_wait($email, $permission);
                if ($resendWait > 0) {
                    $errors[] = 'A link was already emailed a moment ago. Check that inbox (and spam folder), or try again in ' . (int)ceil($resendWait / 60) . ' minute(s).';
                } else {
                    $name = trim(($member['firstName'] ?? '') . ' ' . ($member['lastName'] ?? '')) ?: $email;
                    $token = membership_access_create($name, $member['memberNumber'] ?? '', $permission);
                    if ($token === false) {
                        $errors[] = 'Could not create a sign-in link right now — please try again in a moment.';
                    } else {
                        $url = membership_link_text($permission, $token);
                        $what = $permissions[$permission];
                        $body = "A sign-in link for \"$what\" was requested for this email address on the ETCC Membership Manager.\n\n" .
                            "Use it here:\n" . $url . "\n\n" .
                            "This link signs you in to $what without a password (view-only on the other club sites) and keeps working on this device until it is revoked. " .
                            "If you didn't request this, you can ignore this email — nothing happens unless someone opens the link.";
                        if (membership_send_mail($email, 'ETCC — your ' . $what . ' link', $body) === true) {
                            membership_access_request_record($email, $permission);
                            membership_access_log($permission, $name, 'Request form (to ' . $email . ')', 'Link emailed');
                            $result = 'sent';
                        } else {
                            $errors[] = 'Could not send the email right now — please try again in a moment.';
                        }
                    }
                }
            }
        }
    }
}

// The five website permissions, as radio buttons (custom permissions added in Admin sign in nowhere, so they are not offered).
// A previous choice (or ?permission=key in the address) stays selected.
$chosen = (string)($_POST['permission'] ?? $_GET['permission'] ?? '');
$radios = '';
$i = 0;
foreach (['website_login', 'carshow', 'sam', 'vettefest', 'all_sites'] as $key) {
    if (!isset($permissions[$key])) continue;
    $i++;
    $radios .= '<label style="display:flex;align-items:center;gap:8px;font-weight:400;margin:6px 0;cursor:pointer">' .
        '<input type="radio" name="permission" value="' . $h($key) . '"' . ($key === $chosen ? ' checked' : '') . ($i === 1 ? ' required' : '') . '> ' .
        $h($permissions[$key]) . '</label>';
}

if ($result === 'sent') {
    $html = '<p class="success">Check your email for a sign-in link.</p>';
} elseif ($result === 'declined') {
    $html = '<div class="errors"><p style="margin:0">Permission not approved.</p></div>' .
        '<p style="text-align:center">This email address is not on the approved list for this permission. ' .
        'If you believe this is a mistake, contact the club administrator to request access.</p>';
} else {
    $html = '';
    if ($errors) $html .= '<div class="errors">' . implode('', array_map(function ($e) use ($h) { return '<p style="margin:0">' . $h($e) . '</p>'; }, $errors)) . '</div>';
    $html .= '<form method="post">' .
        '<div class="form-row"><label>What do you need access to?</label>' . $radios . '</div>' .
        '<div class="form-row"><label for="f-email">Your email address</label>' .
        '<input type="email" id="f-email" name="email" required style="width:100%;padding:9px 10px;border:1px solid #e3e6ea;border-radius:7px;font-size:14px;font-family:inherit"></div>' .
        '<button type="submit" class="btn">Request access</button></form>';
}
membership_reset_page('Request Access', 'East Tennessee Corvette Club — Membership Manager', $html);
