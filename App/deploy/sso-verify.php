<?php
// Lets the club's OTHER websites (CarShow, SAM, VetteFest) check a member's personal link without sharing this site's
// data files -- a server-to-server HTTPS call, never from a browser. This site stays the one place that creates and
// revokes links (Admin -> Access Control); a site just asks "is this token good FOR ME, and whose is it?" and signs the
// member in locally (read-only) on a yes.
//
// Request:  POST sso-verify.php   body {"token": "mmaccess_...", "site": "carshow" | "sam" | "vettefest"}
//           optional header X-SSO-Key: <$SSO_SHARED_KEY from secrets.php>; not required, but if sent it must be right
// Response: 200 {"ok": true, "label": "Jane Smith", "memberNumber": "123", "access": "read"}
//           200 {"ok": false}   -- wrong token, revoked, malformed, or a link made for a DIFFERENT website
//           401 {"ok": false, "error": "..."}  -- a wrong X-SSO-Key was sent
//           429 {"ok": false, "error": "..."}  -- too many wrong keys from this caller
// A token is 48 random hex characters, so it is the real secret: the endpoint needs no key to be safe to call, and a
// token made for one website never verifies for another. Calling it does NOT consume or expire the token; it records
// the use (lastUsedAt/useCount) like using the link directly.
require __DIR__ . '/secrets.php';
require __DIR__ . '/lib.php';
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('X-Content-Type-Options: nosniff');
header('Content-Type: application/json');

function sso_out($status, $payload) {
    http_response_code($status);
    echo json_encode($payload, JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') sso_out(405, ['ok' => false, 'error' => 'Method not allowed.']);

// Same lockout shape as the login and the daily-sync token: 5 wrong keys from one caller blocks it for 15 minutes.
$ip = (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown');
$key = 'sso:' . $ip;
$wait = membership_login_lockout_remaining($key);
if ($wait > 0) {
    header('Retry-After: ' . $wait);
    sso_out(429, ['ok' => false, 'error' => 'Too many attempts.']);
}

// A key is optional; when one IS sent it must match (and wrong ones count toward the lockout).
$given = (string)($_SERVER['HTTP_X_SSO_KEY'] ?? '');
if ($given !== '') {
    $want = isset($SSO_SHARED_KEY) ? (string)$SSO_SHARED_KEY : '';
    $authorized = $want !== '' && hash_equals($want, $given);
    membership_login_record($key, $authorized);
    if (!$authorized) sso_out(401, ['ok' => false, 'error' => 'Invalid X-SSO-Key.']);
}

$raw = file_get_contents('php://input', false, null, 0, 4096);
$body = json_decode((string)$raw, true);
$token = is_array($body) ? (string)($body['token'] ?? '') : '';
$site = is_array($body) ? (string)($body['site'] ?? '') : '';
if ($token === '' || !isset(MEMBERSHIP_PERMISSION_SITES[$site])) sso_out(400, ['ok' => false, 'error' => 'Malformed request.']);

$label = membership_access_check($token, $site);
if ($label !== false) membership_access_log($site, (string)$label, 'Personal link');
sso_out(200, $label !== false ? ['ok' => true, 'label' => $label, 'memberNumber' => (string)($GLOBALS['access_last_number'] ?? ''), 'access' => 'read'] : ['ok' => false]);
