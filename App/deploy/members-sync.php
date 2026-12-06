<?php
// Daily-sync endpoint, called by the scheduled task on the club's computer (App/sync/sync-members.js),
// not by a browser. It carries the full roster parsed from the ClubExpress "Additional Member Data"
// export, or a failure report, authenticated with a sync token generated in the Developer menu
// (header X-Sync-Token; only the token's SHA-256 hash is stored here).
//
//   POST JSON { members: [...], rejected: [...], sourceFile }   apply the roster as a full import
//   POST JSON { status: "failed", error: "..." }                record that the sync could not run
//   POST JSON { status: "poll" }                                 "Sync now" pressed? -> { requested: true } once; also
//                                                                { dashboard: {trigger, renderToken} } when a Dashboard email is due
//                                                                ({ membership: {...} } likewise for the Membership email;
//                                                                { waivers: {trigger} } when the insurance waiver download is due)
//   POST JSON { status: "waivers", ok, saved, error }            the result of that download
//   POST JSON { status: "dashboard", kind, image: base64 PNG }   the screenshot to email (or "dashboardFailed")
//
// A full import that is identical to the current roster writes nothing (no new snapshot or log row);
// one smaller than half the current roster is refused as a probable truncated export.
require __DIR__ . '/lib.php';
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('X-Content-Type-Options: nosniff');
header('Content-Type: application/json');

function sync_out($status, $payload) {
    http_response_code($status);
    echo json_encode($payload, JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') sync_out(405, ['ok' => false, 'error' => 'Method not allowed.']);

$token = (string)($_SERVER['HTTP_X_SYNC_TOKEN'] ?? '');
if ($token === '') {
    $h = (string)($_SERVER['HTTP_AUTHORIZATION'] ?? ($_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? ''));
    if (stripos($h, 'Bearer ') === 0) $token = trim(substr($h, 7));
}

// Same lockout idea as the login: 5 wrong tokens from one address blocks it for 15 minutes.
$key = 'sync:' . (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown');
$wait = membership_login_lockout_remaining($key);
if ($wait > 0) {
    header('Retry-After: ' . $wait);
    sync_out(429, ['ok' => false, 'error' => 'Too many attempts.']);
}
$authorized = membership_sync_token_ok($token);
membership_login_record($key, $authorized);
if (!$authorized) sync_out(401, ['ok' => false, 'error' => 'Invalid or missing sync token.']);

$raw = file_get_contents('php://input', false, null, 0, 40 * 1024 * 1024 + 1);
if ($raw === false || strlen($raw) > 40 * 1024 * 1024) sync_out(413, ['ok' => false, 'error' => 'That payload is too large.']);
$body = json_decode($raw, true);
if (!is_array($body)) sync_out(400, ['ok' => false, 'error' => 'Malformed request.']);

// The small poll task on the club's computer asks whether "Sync now" was pressed; the first poll after a press claims it.
if (($body['status'] ?? '') === 'poll') {
    $trig = membership_sync_claim();
    // The same poll also carries the Dashboard email: 'dashboard' is null, or {trigger, renderToken} when one is due.
    sync_out(200, ['ok' => true, 'requested' => $trig !== false, 'trigger' => $trig, 'dashboard' => membership_dashmail_claim(), 'membership' => membership_dashmail_claim('membership'), 'waivers' => membership_waiver_claim()]);
}

// Dashboard email: the club computer posts the screenshot it took of the Dashboard (base64 PNG), which is emailed to the
// recipients (or only the admin mailbox for a test), or the reason it could not take it.
if (($body['status'] ?? '') === 'dashboard') {
    @include __DIR__ . '/secrets.php';
    require_once __DIR__ . '/mailer.php';
    $kind = membership_dashmail_kind($body['kind'] ?? '');
    $claim = membership_dashmail_read($kind);
    $trigger = (string)($claim['claimedTrigger'] ?? '');
    if ($trigger === '') sync_out(409, ['ok' => false, 'message' => 'No Dashboard email was waiting for a picture.']);
    $png = base64_decode((string)($body['image'] ?? ''), true);
    if ($png === false) { membership_dashmail_finish(false, 'The picture could not be read.', 0, $kind); sync_out(422, ['ok' => false, 'message' => 'The picture could not be read.']); }
    list($ok, $n, $msg) = membership_dashmail_deliver($png, $trigger, (int)($body['cssWidth'] ?? 1100), (string)($body['percent'] ?? ''), $kind);
    membership_dashmail_finish($ok, $msg, $n, $kind);
    sync_out($ok ? 200 : 502, ['ok' => $ok, 'sent' => $n, 'message' => $msg]);
}
if (($body['status'] ?? '') === 'dashboardFailed') {
    membership_dashmail_finish(false, 'The screenshot failed: ' . membership_clean_str($body['error'] ?? 'unknown error'), 0, membership_dashmail_kind($body['kind'] ?? ''));
    sync_out(200, ['ok' => true, 'recorded' => 'failure']);
}

// Text of saved waiver emails, for history rows recorded without it (sync/waivers-backfill.js).
if (($body['status'] ?? '') === 'waiverEmails') {
    sync_out(200, ['ok' => true, 'filled' => membership_waiver_backfill($body['emailList'] ?? [])]);
}

// A waiver PDF from the club computer, kept in the private data folder so the result email can link to it (waiver-view.php).
if (($body['status'] ?? '') === 'waiverFile') {
    $f = membership_waiver_pdf_name((string)($body['file'] ?? ''));
    $pdf = base64_decode((string)($body['data'] ?? ''), true);
    if ($f === '' || $pdf === false || strncmp($pdf, '%PDF', 4) !== 0 || strlen($pdf) > 14 * 1024 * 1024) sync_out(422, ['ok' => false, 'error' => 'That is not a usable PDF.']);
    $dir = membership_data_dir('waiver-pdfs');
    sync_out(file_put_contents($dir . '/' . $f, $pdf) === strlen($pdf) ? 200 : 500, ['ok' => true]);
}

// Insurance waiver job: how the download on the club computer went (a count, never names).
if (($body['status'] ?? '') === 'waivers') {
    @include __DIR__ . '/secrets.php';
    require_once __DIR__ . '/mailer.php';
    if (empty(membership_waiver_read()['claimedTrigger'])) sync_out(409, ['ok' => false, 'message' => 'No waiver run was waiting for a result.']);
    list(, $msg) = membership_waiver_finish(!empty($body['ok']), (int)($body['saved'] ?? 0), (string)($body['error'] ?? ''), $body);
    sync_out(200, ['ok' => true, 'message' => $msg]); // recorded, whether or not the run itself worked
}

// The task could not produce an export (ClubExpress signed out, page changed...): show it on the site.
if (($body['status'] ?? '') === 'failed') {
    membership_sync_status_write(false, 'Data import failed: ' . membership_clean_str($body['error'] ?? 'unknown error'));
    sync_out(200, ['ok' => true, 'recorded' => 'failure']);
}

// The "Members who have not logged in" report (sent after the roster by the same run), or its failure.
if (($body['status'] ?? '') === 'nliFailed') {
    membership_nli_fail('Not-logged-in report failed: ' . membership_clean_str($body['error'] ?? 'unknown error'));
    sync_out(200, ['ok' => true, 'recorded' => 'failure']);
}
if (($body['mode'] ?? '') === 'notLoggedIn') {
    $err = membership_nli_save($body['rows'] ?? null, (string)($body['sourceFile'] ?? 'not-logged-in.csv'));
    if ($err !== '') sync_out(422, ['ok' => false, 'error' => $err]);
    sync_out(200, ['ok' => true, 'rows' => count($body['rows'])]);
}

$r = membership_import_commit($body['members'] ?? null, $body['rejected'] ?? [], 'full', (string)($body['sourceFile'] ?? 'daily-sync.csv'), 'scheduled',
    ['minRosterFraction' => 0.5, 'skipIfUnchanged' => true]);
$p = $r['payload'];
if (!empty($p['ok'])) {
    $msg = $p['changed'] ? ($p['added'] . ' added, ' . $p['updated'] . ' updated, ' . $p['notInFile'] . ' no longer in the export') : 'No changes since the last sync';
    membership_sync_status_write(true, $msg, ['changed' => $p['changed'], 'rows' => count($body['members']), 'added' => $p['added'], 'updated' => $p['updated'], 'notInFile' => $p['notInFile'], 'rejected' => $p['rejected']]);
} else {
    membership_sync_status_write(false, 'Data import refused: ' . ($p['error'] ?? 'import failed'));
}
sync_out($r['status'], $p);
