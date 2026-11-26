<?php
// Lets the club's OTHER websites (CarShow, SilentAuctionManager, VetteFest, ...) verify a member access link's
// token without sharing this site's data files -- a server-to-server HTTPS call, never from a browser. This site
// stays the one place that creates and revokes access links (Developer -> Member access links); the other sites
// just ask "is this token good, and whose is it?" and sign the member in locally on a yes.
//
// Request:  POST sso-verify.php
//           header  X-SSO-Key: <the shared secret in both sites' secrets.php, as $SSO_SHARED_KEY>
//           body    {"token": "mmaccess_..."}
// Response: 200 {"ok": true, "label": "Jane Smith"}   -- the token is valid and unrevoked
//           200 {"ok": false}                          -- wrong token, revoked, or malformed request
//           401 {"ok": false, "error": "..."}           -- wrong or missing X-SSO-Key
//           429 {"ok": false, "error": "..."}           -- too many wrong keys from this caller
//
// Calling it does NOT consume or expire the token (the same link can sign someone in again later); it does
// record the use (lastUsedAt/useCount) exactly like using the link on this site directly.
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

$given = (string)($_SERVER['HTTP_X_SSO_KEY'] ?? '');
$want = isset($SSO_SHARED_KEY) ? (string)$SSO_SHARED_KEY : '';
$authorized = $want !== '' && $given !== '' && hash_equals($want, $given);
membership_login_record($key, $authorized);
if (!$authorized) sso_out(401, ['ok' => false, 'error' => 'Invalid or missing X-SSO-Key.']);

$raw = file_get_contents('php://input', false, null, 0, 4096);
$body = json_decode((string)$raw, true);
$token = is_array($body) ? (string)($body['token'] ?? '') : '';
if ($token === '') sso_out(400, ['ok' => false, 'error' => 'Malformed request.']);

$label = membership_access_check($token);
sso_out(200, $label !== false ? ['ok' => true, 'label' => $label] : ['ok' => false]);
