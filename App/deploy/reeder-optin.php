<?php
// Public self-service page: a member opts in to / out of the Reeder Chevrolet Rewards Program.
// Step 1 (form): the member enters their email and picks Opt in or Opt out. Step 2: a confirmation link is emailed to
// that roster address only (so nobody can change someone else's status); the link is a signed, expiring token with
// no stored state. Step 3: opening the link shows a button; pressing it applies the change (a button, not the bare
// link, so mail scanners that pre-open links cannot opt anyone out). Opt-in adds a row to the program table; opt-out
// keeps the row and marks it opted out. Couples sharing one email are all changed together.
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
@include __DIR__ . '/secrets.php';
require __DIR__ . '/lib.php';
require __DIR__ . '/mailer.php';

$h = function ($s) { return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); };
$ip = (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown');
$title = 'Reeder Rewards';
$sub = 'Reeder Chevrolet and the East Tennessee Corvette Club';
$input = 'style="width:100%;padding:9px 10px;border:1px solid #e3e6ea;border-radius:7px;font-size:14px;font-family:inherit"';

function reeder_optin_key() {
    $file = membership_data_dir() . '/reeder-optin-key.json';
    $d = membership_read_json($file, []);
    if (!empty($d['key']) && is_string($d['key'])) return $d['key'];
    $key = bin2hex(random_bytes(32));
    membership_write_json($file, ['key' => $key]);
    return $key;
}
function reeder_optin_token($action, array $numbers) {
    $payload = $action . '|' . implode(',', $numbers) . '|' . (time() + 86400);
    $p = rtrim(strtr(base64_encode($payload), '+/', '-_'), '=');
    return $p . '.' . hash_hmac('sha256', $p, reeder_optin_key());
}
// Returns [action, [numbers]] or null when the token is forged, malformed or expired.
function reeder_optin_parse($token) {
    $parts = explode('.', (string)$token);
    if (count($parts) !== 2 || !hash_equals(hash_hmac('sha256', $parts[0], reeder_optin_key()), $parts[1])) return null;
    $f = explode('|', (string)base64_decode(strtr($parts[0], '-_', '+/')));
    if (count($f) !== 3 || (int)$f[2] < time() || !in_array($f[0], ['in', 'out'], true)) return null;
    return [$f[0], array_values(array_filter(explode(',', $f[1]), 'strlen'))];
}

// The ETCC members page can link here with ?member=NUMBER (and &k=KEY when $REEDER_LINK_KEY is set in secrets.php, which
// keeps the link usable only from that members-only page). The member's details are then shown and the email field is not
// needed. This only identifies who the form is FOR; the change is still applied only after the emailed confirmation.
$linkMember = null;
$linkKey = (string)($_REQUEST['k'] ?? '');
$reqMember = trim((string)($_REQUEST['member'] ?? ''));
if ($reqMember !== '' && (empty($REEDER_LINK_KEY) || hash_equals((string)$REEDER_LINK_KEY, $linkKey))) {
    // ?member= is a member number or, from the ETCC page's script, the signed-in member's name. A name is matched against
    // "First Last", "Last First" and the spouse's first name + last name; it is used only when exactly ONE roster row
    // matches (the member's own name first, a spouse's name only if no member has it) (two members with the same name fall back to the email form).
    $norm = function ($t) { return trim(preg_replace('/\s+/', ' ', preg_replace('/[^a-z ]/', ' ', strtolower((string)$t)))); };
    $want = $norm(preg_replace('/^\s*welcome[,:]?\s*/i', '', $reqMember));
    $byName = []; $bySpouse = [];
    foreach (membership_roster() as $m) {
        if ((string)($m['memberNumber'] ?? '') === $reqMember) { $linkMember = $m; $byName = []; break; }
        if ($want === '') continue;
        $f = $norm($m['firstName'] ?? ''); $l = $norm($m['lastName'] ?? ''); $sp = $norm($m['spouseFirstName'] ?? '');
        if (in_array($want, [$f . ' ' . $l, $l . ' ' . $f], true)) $byName[] = $m;
        elseif ($sp !== '' && in_array($want, [$sp . ' ' . $l, $l . ' ' . $sp], true)) $bySpouse[] = $m;
    }
    // A member's own name wins over a spouse match (a couple lists each other as spouse).
    if (!$linkMember && count($byName) === 1) $linkMember = $byName[0];
    elseif (!$linkMember && !$byName && count($bySpouse) === 1) $linkMember = $bySpouse[0];
}
function reeder_optin_card($m, $h) {
    $addr = trim(trim((string)($m['address'] ?? '')) . ', ' . trim((string)($m['city'] ?? '')) . ', ' . trim(trim((string)($m['state'] ?? '')) . ' ' . trim((string)($m['zip'] ?? ''))), ' ,');
    return '<div style="background:#f6f7f9;border:1px solid #e3e6ea;border-radius:8px;padding:10px 12px;margin-bottom:10px;font-size:14px;line-height:1.5">' .
        '<b>' . $h(trim(($m['firstName'] ?? '') . ' ' . ($m['lastName'] ?? ''))) . '</b><br>' .
        ($addr !== '' ? $h($addr) . '<br>' : '') . $h($m['email'] ?? '') . '</div>';
}

// OK button for the finished/notice pages: closes this tab when the browser allows it (the ETCC link opens a new tab),
// otherwise goes to the login page.
// Where OK / Cancel go: the page the member came from (the ETCC site link), carried through the form as `ret`. Only
// etccwebsite.com addresses are accepted, so this cannot be used as an open redirect; the default is the club site.
$ret = (string)($_POST['ret'] ?? $_GET['ret'] ?? ($_SERVER['HTTP_REFERER'] ?? ''));
if (!preg_match('#^https://([a-z0-9-]+\.)?etccwebsite\.com(/|$)#i', $ret)) $ret = 'https://www.etccwebsite.com/';
$retJs = htmlspecialchars(json_encode($ret, JSON_UNESCAPED_SLASHES), ENT_QUOTES, 'UTF-8'); // a JS string, HTML-escaped for the onclick attribute
$okBtn = '<button type="button" class="btn" style="margin-top:14px" onclick="window.close();setTimeout(function(){location.href=' . $retJs . '},300)">OK</button>';
$html = '';
$token = (string)($_GET['t'] ?? $_POST['t'] ?? '');

if ($token !== '') {
    $parsed = reeder_optin_parse($token);
    if (!$parsed) {
        $html = '<div class="errors"><p style="margin:0">This link is invalid or has expired.</p></div><p style="text-align:center"><a href="reeder-optin.php">Start again</a></p>';
    } elseif ($_SERVER['REQUEST_METHOD'] === 'POST') {
        $ok = true;
        foreach ($parsed[1] as $n) { if (!membership_reeder_set($n, $parsed[0] === 'in')) $ok = false; }
        $html = $ok
            ? '<p class="success">' . ($parsed[0] === 'in' ? 'You are opted in to the Reeder Rewards.' : 'You are opted out of the Reeder Rewards.') . '</p>' . $okBtn
            : '<div class="errors"><p style="margin:0">Could not save that right now. Please try again in a moment.</p></div>';
    } else {
        // Who this applies to, from the membership table. Shown only here, after the emailed link has proven the
        // reader controls the address, never on the public first page.
        $who = '';
        $byNumber = [];
        foreach (membership_roster() as $m) { if (!empty($m['memberNumber'])) $byNumber[(string)$m['memberNumber']] = $m; }
        foreach ($parsed[1] as $n) {
            $m = $byNumber[(string)$n] ?? null;
            if (!$m) continue;
            $who .= reeder_optin_card($m, $h);
        }
        $html = '<form method="post"><input type="hidden" name="t" value="' . $h($token) . '">' . $who .
            '<p style="text-align:center">Confirm that you want to <b>' . ($parsed[0] === 'in' ? 'opt in to' : 'opt out of') . '</b> the Reeder Rewards.</p>' .
            '<button type="submit" class="btn">Confirm</button></form>';
    }
} else {
    $errors = [];
    $sent = false;
    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        $wait = membership_login_lockout_remaining('optin:' . $ip);
        $email = $linkMember ? trim((string)($linkMember['email'] ?? '')) : trim((string)($_POST['email'] ?? ''));
        $action = (string)($_POST['action'] ?? '');
        if ($wait > 0) {
            $errors[] = 'Too many attempts from this connection. Try again in ' . (int)ceil($wait / 60) . ' minute(s).';
        } elseif (!in_array($action, ['in', 'out'], true)) {
            $errors[] = 'Choose Opt in or Opt out.';
        } elseif (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            $errors[] = 'Enter a valid email address.';
        } else {
            $members = $linkMember ? [$linkMember] : membership_members_by_email($email);
            membership_login_record('optin:' . $ip, count($members) > 0);
            if ($members) {
                $numbers = [];
                foreach ($members as $m) { if (!empty($m['memberNumber'])) $numbers[] = (string)$m['memberNumber']; }
                $resendWait = membership_access_request_wait($email, 'reeder-' . $action);
                if ($resendWait > 0) {
                    $errors[] = 'A confirmation was already emailed a moment ago. Check that inbox (and spam folder), or try again in ' . (int)ceil($resendWait / 60) . ' minute(s).';
                } else {
                    $url = membership_reset_base_url('reeder-optin.php') . '?t=' . reeder_optin_token($action, $numbers);
                    $what = $action === 'in' ? 'opt in to' : 'opt out of';
                    $body = "Someone asked to $what the Reeder Rewards for this email address on the ETCC Membership Manager.\n\n" .
                        "To confirm, open this link and press Confirm (it works for 24 hours):\n" . $url . "\n\n" .
                        "If you did not ask for this, ignore this email. Nothing changes unless the link is confirmed.";
                    if (membership_send_mail($email, 'ETCC - confirm your Reeder Rewards ' . ($action === 'in' ? 'opt-in' : 'opt-out'), $body) === true) {
                        membership_access_request_record($email, 'reeder-' . $action);
                        $sent = true;
                    } else {
                        $errors[] = 'Could not send the email right now. Please try again in a moment.';
                    }
                }
            } else {
                $sent = true; // same answer as a real member, so the page does not reveal who is on the roster
            }
        }
    }
    if ($sent) {
        $html = '<p class="success">If that email address is on the club roster, a confirmation link is on its way. Open it and press Confirm to finish.</p>' . $okBtn;
    } else {
        if ($errors) $html .= '<div class="errors">' . implode('', array_map(function ($e) use ($h) { return '<p style="margin:0">' . $h($e) . '</p>'; }, $errors)) . '</div>';
        // One button, decided by the member's current status: Opt In if not enrolled, Opt Out if enrolled. Only when the member
        // is identified by the link (the status is shown only to them); the email form can't know, so it offers both buttons.
        $mkBtn = function ($act, $label, $first) { return '<button type="submit" name="action" value="' . $act . '" class="btn" style="width:100%;' . ($first ? '' : 'margin-top:10px;') . '">' . $label . '</button>'; };
        $actionButtons = $linkMember
            ? (membership_reeder_is_enrolled($linkMember['memberNumber'] ?? '') ? $mkBtn('out', 'Opt-Out', true) : $mkBtn('in', 'Opt-In', true))
            : $mkBtn('in', 'Opt-In', true) . $mkBtn('out', 'Opt-Out', false);
        $html .= '<form method="post">' .
            ($linkMember
                ? reeder_optin_card($linkMember, $h) . '<input type="hidden" name="member" value="' . $h($reqMember) . '"><input type="hidden" name="k" value="' . $h($linkKey) . '">'
                : '<div class="form-row"><label for="f-email">Your club email address</label><input type="email" id="f-email" name="email" required ' . $input . '></div>') .
            $actionButtons .
            '<input type="hidden" name="ret" value="' . $h($ret) . '">' .
            '<a href="' . $h($ret) . '" style="display:block;text-align:center;margin-top:10px;padding:10px;border:1px solid #e3e6ea;border-radius:8px;color:#1a1a1a;text-decoration:none;font-weight:600;font-size:15px">Cancel</a></form>';
    }
}
membership_reset_page($title, $sub, $html, [
    'back' => false,
    'logoHtml' => '<div style="display:flex;align-items:center;justify-content:center;gap:18px;flex-wrap:wrap;margin-bottom:14px">' .
        '<img src="ETCClogoWhiteBackground.png" alt="East Tennessee Corvette Club" style="height:70px;width:auto;max-width:45%">' .
        '<img src="reeder-logo.jpg" alt="Reeder Chevrolet" style="height:55px;width:auto;max-width:50%"></div>',
    'css' => ':root{--red:#c60204;--red-dark:#8f0103}.panel{border-top:5px solid #c60204}',
]);
