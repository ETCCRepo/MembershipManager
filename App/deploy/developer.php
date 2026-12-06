<?php
// Developer menu API: unlock with the developer password, then change the
// website login password and the developer password, and read a system check.
// POST JSON only, session + CSRF protected. Only password HASHES are stored
// (data/auth.json, denied to HTTP); passwords are never logged or returned.
require __DIR__ . '/secrets.php';
require __DIR__ . '/lib.php';
require __DIR__ . '/mailer.php';
membership_session_start();
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('X-Content-Type-Options: nosniff');
header('Content-Type: application/json');

function dev_out($status, $payload) {
    http_response_code($status);
    echo json_encode($payload, JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

function dev_status() {
    $auth = membership_auth_read();
    $out = ['ok' => true, 'unlocked' => membership_dev_unlocked()];
    $out['settings'] = membership_settings_read();
    $out['sync'] = membership_sync_public();
    $to = membership_mail_recipient();
    $out['mail'] = ['smtp' => (membership_smtp_config() !== null), 'to' => substr($to, 0, 1) . '***' . substr($to, (int)strrpos($to, '@'))];
    if (!$out['unlocked']) return $out;
    $out['syncLog'] = membership_sync_log_read(60);
    $out['accessLinks'] = membership_access_list();
    $out['permissions'] = array_map(function ($key, $label) {
        return ['key' => $key, 'label' => $label, 'builtin' => isset(MEMBERSHIP_BUILTIN_PERMISSIONS[$key]), 'approved' => membership_permission_list($key, true)];
    }, array_keys(membership_permissions()), array_values(membership_permissions()));
    $out['accessReport'] = membership_access_report();
    $out['accessLog'] = membership_access_log_list();
    $out['emailLog'] = membership_email_log_list();
    membership_waiver_migrate_notice_list(); // once: the old waiver notice list joins the job result email's list
    $out['dashmail'] = membership_dashmail_public();
    $out['membmail'] = membership_dashmail_public('membership');
    $out['waivers'] = membership_waiver_public();
    $out['jobNotify'] = membership_job_notify_read();
    $out['reeder'] = ['members' => membership_reeder_list(), 'runHistory' => membership_reeder_history_list(), 'cronCommand' => '/usr/bin/php ' . __DIR__ . '/reeder-cron.php', 'queuedRemovals' => array_map(function ($r) { return $r['name'] ?: ('Member #' . $r['memberNumber']); }, membership_reeder_removed_rows()), 'settings' => membership_reeder_settings(), 'fields' => MEMBERSHIP_REEDER_FIELDS];
    $members = membership_read_json(membership_members_file(), []);
    $snapDir = membership_data_dir('snapshots');
    $out['system'] = [
        'phpVersion' => PHP_VERSION,
        'dataFolderWritable' => is_writable(membership_data_dir()),
        'rosterFilePresent' => is_file(membership_members_file()),
        'rosterRecords' => isset($members['members']) && is_array($members['members']) ? count($members['members']) : 0,
        'lastImport' => $members['importedAt'] ?? null,
        'snapshots' => count(glob($snapDir . '/*.json') ?: []),
        'importBatches' => count(membership_read_json(membership_import_log_file(), [])),
        'websitePasswordSource' => isset($auth['siteHash']) ? 'Developer menu' : 'secrets.php',
        'developerPasswordIsInitial' => !isset($auth['devHash']),
        'passwordsUpdatedAt' => $auth['updatedAt'] ?? null,
        'sessionIdleHours' => MEMBERSHIP_SESSION_IDLE / 3600,
        'developerIdleMinutes' => MEMBERSHIP_DEV_IDLE / 60,
        'https' => !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off',
        'recoveryEmail' => (membership_smtp_config() !== null) ? 'SMTP configured' : 'No SMTP in secrets.php (falls back to PHP mail(), may land in spam)',
    ];
    return $out;
}

if (!membership_is_authenticated()) dev_out(401, ['ok' => false, 'error' => 'Please log in first.']);
if ($_SERVER['REQUEST_METHOD'] !== 'POST') dev_out(405, ['ok' => false, 'error' => 'Method not allowed.']);
$token = (string)($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
if (empty($_SESSION['membership_csrf']) || !hash_equals($_SESSION['membership_csrf'], $token)) {
    dev_out(403, ['ok' => false, 'error' => 'Your session expired — reload the page and try again.']);
}
$raw = file_get_contents('php://input', false, null, 0, 20000);
$body = json_decode((string)$raw, true);
if (!is_array($body)) dev_out(400, ['ok' => false, 'error' => 'Malformed request.']);
$action = (string)($body['action'] ?? '');

if ($action === 'status') {
    if (membership_dev_unlocked()) membership_dev_touch();
    dev_out(200, dev_status());
}

if ($action === 'lock') {
    unset($_SESSION['membership_dev_until']);
    dev_out(200, dev_status());
}

if ($action === 'unlock') {
    // Throttled separately from the website login: 5 wrong developer
    // passwords from one IP locks the developer menu for 15 minutes.
    $key = 'dev:' . (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown');
    $wait = membership_login_lockout_remaining($key);
    if ($wait > 0) {
        header('Retry-After: ' . $wait);
        dev_out(429, ['ok' => false, 'error' => 'Too many attempts. Try again in ' . ceil($wait / 60) . ' minute(s).']);
    }
    $ok = membership_verify_password($body['password'] ?? '', membership_dev_hash());
    membership_login_record($key, $ok);
    if (!$ok) dev_out(401, ['ok' => false, 'error' => 'Incorrect Admin password.']);
    membership_dev_touch();
    dev_out(200, dev_status());
}

// Everything below needs the developer menu to be unlocked.
if (!membership_dev_unlocked()) dev_out(403, ['ok' => false, 'error' => 'The Admin menu is locked. Enter the Admin password.']);
membership_dev_touch();

if ($action === 'change_site_password') {
    $new = (string)($body['newPassword'] ?? '');
    $problem = membership_password_problem($new);
    if ($problem !== '') dev_out(422, ['ok' => false, 'error' => $problem]);
    $saved = membership_auth_update(['siteHash' => membership_hash_password($new)]);
    if (!$saved) dev_out(500, ['ok' => false, 'error' => 'Could not save the new password. Nothing was changed.']);
    // Every other browser is signed out; keep this one signed in.
    $_SESSION['membership_auth_version'] = (int)($saved['siteVersion'] ?? 0);
    dev_out(200, array_merge(dev_status(), ['message' => 'Website login password changed. Everyone else has been signed out.']));
}

if ($action === 'permission_member_delete') {
    $key = (string)($body['permission'] ?? '');
    $mn = trim((string)($body['memberNumber'] ?? ''));
    $perms = membership_permissions();
    if (!isset($perms[$key]) || $mn === '') dev_out(422, ['ok' => false, 'error' => 'Unknown permission or member.']);
    if (!membership_permission_delete_member($key, $mn)) dev_out(500, ['ok' => false, 'error' => 'Could not delete that entry.']);
    dev_out(200, array_merge(dev_status(), ['message' => 'Entry deleted. Access and any sign-in link were removed.']));
}

if ($action === 'permission_set') {
    $key = (string)($body['permission'] ?? '');
    $memberNumber = (string)($body['memberNumber'] ?? '');
    $approve = !empty($body['approved']);
    $perms = membership_permissions();
    if (!isset($perms[$key])) dev_out(422, ['ok' => false, 'error' => 'Unknown permission.']);
    if ($memberNumber === '') dev_out(422, ['ok' => false, 'error' => 'Missing member number.']);
    $ok = $approve ? membership_permission_approve($key, $memberNumber) : membership_permission_revoke($key, $memberNumber);
    if (!$ok) dev_out(500, ['ok' => false, 'error' => 'Could not save that change.']);
    dev_out(200, array_merge(dev_status(), ['message' => $approve ? 'Approved for ' . $perms[$key] . '.' : 'Access revoked for ' . $perms[$key] . ' (any sign-in link it issued was also revoked).']));
}

if ($action === 'permission_save') {
    $key = isset($body['permission']) && $body['permission'] !== '' ? (string)$body['permission'] : null;
    list($newKey, $err) = membership_permission_define($key, $body['label'] ?? '');
    if ($err !== '') dev_out(422, ['ok' => false, 'error' => $err]);
    dev_out(200, array_merge(dev_status(), ['message' => $key === null ? 'Permission added.' : 'Permission renamed.']));
}

if ($action === 'permission_delete') {
    if (!membership_permission_delete((string)($body['permission'] ?? ''))) dev_out(422, ['ok' => false, 'error' => 'That permission cannot be deleted.']);
    dev_out(200, array_merge(dev_status(), ['message' => 'Permission deleted. Its approved list and sign-in links were removed.']));
}

if ($action === 'reeder_member_set') {
    $mn = trim((string)($body['memberNumber'] ?? ''));
    if ($mn === '') dev_out(422, ['ok' => false, 'error' => 'Missing member number.']);
    $enroll = !empty($body['enrolled']);
    if (!membership_reeder_set($mn, $enroll)) dev_out(500, ['ok' => false, 'error' => 'Could not save that change.']);
    dev_out(200, array_merge(dev_status(), ['message' => $enroll ? 'Member opted in to the Reeder Rewards.' : 'Member opted out of the Reeder Rewards.']));
}

if ($action === 'reeder_member_delete') {
    $mn = trim((string)($body['memberNumber'] ?? ''));
    $told = false;
    if (!empty($body['notifyReeder'])) {
        // Reeder is told in the next email sent to Reeder, not now: keep a copy of the member's details until then.
        if (!membership_reeder_queue_removed($mn)) dev_out(500, ['ok' => false, 'error' => 'Could not queue the notice to Reeder. The entry was not deleted.']);
        $told = true;
    }
    if ($mn === '' || !membership_reeder_delete($mn)) dev_out(500, ['ok' => false, 'error' => 'Could not delete that entry.']);
    dev_out(200, array_merge(dev_status(), ['message' => 'Entry deleted from the Reeder Rewards.' . ($told ? ' Reeder will be told the member opted out in the next email sent to Reeder.' : '')]));
}

if ($action === 'reeder_schedule_save') {
    $err = membership_reeder_schedule_save($body['scheduleDay'] ?? 0);
    if ($err !== '') dev_out(422, ['ok' => false, 'error' => $err]);
    dev_out(200, array_merge(dev_status(), ['message' => 'Schedule saved.']));
}

if ($action === 'reeder_settings_save') {
    $err = membership_reeder_settings_save($body['toEmail'] ?? '', $body['subject'] ?? '', $body['body'] ?? '', array_key_exists('scheduleDay', $body) ? $body['scheduleDay'] : null);
    if ($err !== '') dev_out(422, ['ok' => false, 'error' => $err]);
    dev_out(200, array_merge(dev_status(), ['message' => 'Reeder email settings saved.']));
}

if ($action === 'reeder_test') {
    // Sends the summary email (every member who has opted in or out, filled into the template) to the admin mailbox
    // only -- never to Reeder -- so the wording and lists can be checked.
    $pending = array_filter(membership_reeder_list(), 'membership_reeder_pending');
    if (!$pending && !membership_reeder_removed_rows()) dev_out(422, ['ok' => false, 'error' => 'No status changes are waiting to be reported to Reeder (every change has already been sent).']);
    list($subject, $text) = membership_reeder_digest(membership_reeder_settings());
    $r = membership_send_mail(membership_mail_recipient(), $subject, $text);
    if ($r !== true) dev_out(500, ['ok' => false, 'error' => 'The test email could not be sent.']);
    dev_out(200, array_merge(dev_status(), ['message' => 'Test email sent to the admin mailbox (not to Reeder).']));
}

if ($action === 'reeder_send') {
    // Sends the summary email to the saved Reeder address and flags those members so they are not sent again.
    $r = membership_reeder_send_pending();
    if (!is_int($r)) dev_out(422, ['ok' => false, 'error' => (string)$r]);
    dev_out(200, array_merge(dev_status(), ['message' => 'Email sent to Reeder with ' . $r . ' member' . ($r === 1 ? '' : 's') . '. They will not be sent again unless their status changes or you press Notify Reeder.']));
}

if ($action === 'reeder_flag') {
    if (!membership_reeder_flag((string)($body['memberNumber'] ?? ''))) dev_out(404, ['ok' => false, 'error' => 'That member is not in the program.']);
    dev_out(200, array_merge(dev_status(), ['message' => 'Member added to the next email to Reeder.']));
}

if ($action === 'dashmail_save') {
    $err = membership_dashmail_save(!empty($body['enabled']), $body['everyDays'] ?? 3, $body['time'] ?? '07:00', $body['recipients'] ?? '', $body['subject'] ?? '', $body['intro'] ?? '',
        $body['startDate'] ?? '', $body['endDate'] ?? '', membership_dashmail_kind($body['kind'] ?? ''), $body['daysBefore'] ?? 3, $body['signature'] ?? null);
    if ($err !== '') dev_out(422, ['ok' => false, 'error' => $err]);
    dev_out(200, array_merge(dev_status(), ['message' => 'Email settings saved.']));
}

if ($action === 'dashmail_send') {
    // Asks the club computer (next time it checks in, within about 5 minutes) to take the screenshot and email it now. A test
    // goes only to the admin mailbox and does not move the automatic schedule; "Send now" goes to the whole list and does.
    // Neither depends on the on/off switch or the start and end dates.
    $test = !empty($body['test']);
    $kind = membership_dashmail_kind($body['kind'] ?? '');
    if (empty(membership_sync_public()['tokenSet'])) dev_out(409, ['ok' => false, 'error' => 'There is no sync token, so the club computer cannot be asked to take the picture. Create a sync token first (Data Import).']);
    if (membership_smtp_config() === null) dev_out(409, ['ok' => false, 'error' => 'Email is not set up on the server (SMTP settings in secrets.php).']);
    if (!$test && !membership_dashmail_recipient_list(membership_dashmail_read($kind)['recipients'])) dev_out(422, ['ok' => false, 'error' => 'Save at least one recipient first.']);
    if (!membership_dashmail_request($test, $kind)) dev_out(500, ['ok' => false, 'error' => 'Could not record the request.']);
    dev_out(200, array_merge(dev_status(), ['message' => ($test ? 'Test requested' : 'Send requested') . '. The club computer checks about every 5 minutes; press Check status to see the result.']));
}

if ($action === 'job_history_delete') {
    if (!membership_job_history_delete((string)($body['job'] ?? ''), (string)($body['at'] ?? ''), (string)($body['message'] ?? ''))) dev_out(404, ['ok' => false, 'error' => 'That history row no longer exists.']);
    dev_out(200, array_merge(dev_status(), ['message' => 'History row deleted.']));
}

if ($action === 'jobnotify_save') {
    $err = membership_job_notify_save((string)($body['job'] ?? ''), (string)($body['mode'] ?? ''), $body['recipients'] ?? '');
    if ($err !== '') dev_out(422, ['ok' => false, 'error' => $err]);
    dev_out(200, array_merge(dev_status(), ['message' => 'Job result email settings saved.']));
}

if ($action === 'waiver_save') {
    $err = membership_waiver_save(!empty($body['enabled']), $body['everyDays'] ?? 1, $body['time'] ?? '07:00', $body['recipients'] ?? '', $body['startDate'] ?? '', $body['endDate'] ?? '', $body['readFrom'] ?? null, $body['folder'] ?? null, $body['everyHours'] ?? null, array_key_exists('onlyWhenFound', $body) ? !empty($body['onlyWhenFound']) : null, array_key_exists('scanFolders', $body) ? (string)$body['scanFolders'] : null, array_key_exists('trustedSenders', $body) ? (string)$body['trustedSenders'] : null, array_key_exists('purgeDays', $body) ? (int)$body['purgeDays'] : null);
    if ($err !== '') dev_out(422, ['ok' => false, 'error' => $err]);
    dev_out(200, array_merge(dev_status(), ['message' => 'Insurance waivers settings saved.']));
}

if ($action === 'waiver_run') {
    // Asks the club computer (next time it checks in) to download new waivers now. Does not depend on the on/off switch.
    if (empty(membership_sync_public()['tokenSet'])) dev_out(409, ['ok' => false, 'error' => 'There is no sync token, so the club computer cannot be asked to work. Create a sync token first (Data Import).']);
    if (!membership_waiver_request()) dev_out(500, ['ok' => false, 'error' => 'Could not record the request.']);
    dev_out(200, array_merge(dev_status(), ['message' => 'Run requested. The club computer checks about every 5 minutes; press Check status to see the result.']));
}

if ($action === 'email_log_get') {
    $e = membership_email_log_get((string)($body['id'] ?? ''));
    if (!$e) dev_out(404, ['ok' => false, 'error' => 'That log entry no longer exists.']);
    dev_out(200, ['ok' => true, 'email' => $e]);
}

if ($action === 'email_log_delete') {
    if (!membership_email_log_delete((string)($body['id'] ?? ''))) dev_out(404, ['ok' => false, 'error' => 'That log entry no longer exists.']);
    dev_out(200, array_merge(dev_status(), ['message' => 'Log entry deleted.']));
}

if ($action === 'report_email') {
    $which = in_array((string)($body['report'] ?? ''), ['reeder', 'notloggedin'], true) ? (string)$body['report'] : 'access';
    $to = trim((string)($body['to'] ?? ''));
    if ($to === '') $to = membership_mail_recipient();
    if (!filter_var($to, FILTER_VALIDATE_EMAIL)) dev_out(422, ['ok' => false, 'error' => 'That is not a valid email address.']);
    list($subject, $text) = membership_report_text($which);
    $r = membership_send_mail($to, $subject, $text);
    if ($r !== true) dev_out(500, ['ok' => false, 'error' => 'The email could not be sent.']);
    dev_out(200, array_merge(dev_status(), ['message' => 'Emailed to ' . $to . '.', 'emailedTo' => $to]));
}

if ($action === 'access_create') {
    $mn = (string)($body['memberNumber'] ?? ''); $pk = (string)($body['permission'] ?? '');
    if ($mn !== '' && $pk !== '') {
        // A link for one approved member + permission: revoked automatically if that approval is removed.
        if (!isset(membership_permissions()[$pk]) || !membership_permission_check($pk, $mn)) dev_out(422, ['ok' => false, 'error' => 'That member is not approved for this permission.']);
        $label = '';
        foreach (membership_roster() as $m) { if ((string)($m['memberNumber'] ?? '') === $mn) { $label = trim(($m['firstName'] ?? '') . ' ' . ($m['lastName'] ?? '')); break; } }
        if ($label === '') dev_out(422, ['ok' => false, 'error' => 'That member is not on the roster.']);
        $token = membership_access_create($label, $mn, $pk);
        if ($token === false) dev_out(500, ['ok' => false, 'error' => 'Could not create the link. Nothing was changed.']);
        dev_out(200, array_merge(dev_status(), ['accessUrl' => membership_link_text($pk, $token), 'accessUrls' => array_map(function ($u) use ($token) { return $u . '?access=' . $token; }, membership_permission_site_urls($pk)), 'accessLabel' => $label,
            'message' => 'New link for ' . $label . ' — copy it now; it will not be shown again.']));
    }
    dev_out(422, ['ok' => false, 'error' => 'Links are created from the member row in Access Control; they cannot be made by name.']);
}

if ($action === 'access_resend') {
    // A link's token is stored only as a hash, so a lost link cannot be re-sent; instead a NEW link is made for the same
    // member + permission and emailed to the member's current roster address. The old link is left alone (revoke it
    // separately if it may have fallen into the wrong hands).
    $id = (string)($body['id'] ?? '');
    $row = null;
    if ($id !== '') {
        foreach (membership_access_read() as $r) { if (($r['id'] ?? '') === $id) { $row = $r; break; } }
        if (!$row || !empty($row['revoked']) || empty($row['memberNumber']) || empty($row['permission'])) {
            dev_out(422, ['ok' => false, 'error' => 'Only an active link the member requested themselves can be re-sent.']);
        }
    } else {
        // From the combined table: a member + permission, whether or not they already have a link.
        $row = ['memberNumber' => (string)($body['memberNumber'] ?? ''), 'permission' => (string)($body['permission'] ?? '')];
        if ($row['memberNumber'] === '' || $row['permission'] === '') dev_out(422, ['ok' => false, 'error' => 'Missing member or permission.']);
    }
    $perms = membership_permissions();
    if (!isset($perms[$row['permission']]) || !membership_permission_check($row['permission'], $row['memberNumber'])) {
        dev_out(422, ['ok' => false, 'error' => 'That member is no longer approved for this permission.']);
    }
    $member = null;
    foreach (membership_roster() as $m) { if ((string)($m['memberNumber'] ?? '') === (string)$row['memberNumber']) { $member = $m; break; } }
    $email = trim((string)($member['email'] ?? ''));
    if (!$member || !filter_var($email, FILTER_VALIDATE_EMAIL)) dev_out(422, ['ok' => false, 'error' => 'There is no email address on the roster for that member.']);
    $wait = membership_access_request_wait($email, $row['permission']);
    if ($wait > 0) dev_out(429, ['ok' => false, 'error' => 'A link was emailed to them a moment ago. Try again in ' . (int)ceil($wait / 60) . ' minute(s).']);
    $name = trim(($member['firstName'] ?? '') . ' ' . ($member['lastName'] ?? '')) ?: $email;
    $token = membership_access_create($name, $row['memberNumber'], $row['permission']);
    if ($token === false) dev_out(500, ['ok' => false, 'error' => 'Could not create a new link. Nothing was sent.']);
    $what = $perms[$row['permission']];
    $text = "A new sign-in link for \"$what\" was requested for this email address on the ETCC Membership Manager.\n\n" .
        "Use it here:\n" . membership_link_text($row['permission'], $token) . "\n\n" .
        "This link signs you in without a password and keeps working on this device until it is revoked. " .
        "If you didn't expect this, you can ignore this email.";
    if (membership_send_mail($email, 'ETCC — your ' . $what . ' link', $text) !== true) {
        dev_out(500, ['ok' => false, 'error' => 'The email could not be sent.']);
    }
    membership_access_request_record($email, $row['permission']);
    membership_access_log($row['permission'], $name, 'Admin (to ' . $email . ')', 'Link emailed');
    dev_out(200, array_merge(dev_status(), ['message' => 'A new link was emailed to ' . $email . '.']));
}

if ($action === 'test_email') {
    // Sends one test message to the recovery mailbox so the SMTP settings in secrets.php can be checked without
    // pressing a "Forgot password" button. At most one every 30 seconds.
    $logFile = membership_data_dir() . '/test-email-log.json';
    $last = (int)(membership_read_json($logFile, [])['lastAt'] ?? 0);
    if (time() - $last < 30) dev_out(429, ['ok' => false, 'error' => 'Please wait a few seconds between test emails.']);
    membership_write_json($logFile, ['lastAt' => time()]);
    $sent = membership_send_mail(membership_mail_recipient(), 'ETCC Membership Manager — test email',
        "This is a test message from the ETCC Membership Manager Developer menu.\n\nIf you can read it, emailed password-recovery links will reach this mailbox.\n");
    if ($sent !== true) dev_out(502, ['ok' => false, 'error' => 'The test email could not be sent: ' . $sent]);
    dev_out(200, array_merge(dev_status(), ['message' => 'Test email sent. Check the recovery mailbox (and its spam folder).']));
}

// The install and remove files for the sync PC (built by build.js). Code only; the sync token is typed in during setup.
if ($action === 'pc_setup') {
    $remove = ($body['which'] ?? '') === 'remove';
    $file = @file_get_contents(__DIR__ . ($remove ? '/pc-remove.bundle' : '/pc-setup.bundle'));
    if ($file === false || $file === '') dev_out(500, ['ok' => false, 'error' => 'That file is not on the server. Deploy the app again.']);
    dev_out(200, ['ok' => true, 'filename' => $remove ? 'Remove-ETCC-PC.cmd' : 'Setup-ETCC-PC.cmd', 'content' => $file]);
}

if ($action === 'sync_token_generate') {
    $token = membership_sync_token_new();
    if ($token === false) dev_out(500, ['ok' => false, 'error' => 'Could not create the token. Nothing was changed.']);
    // The token is returned this one time only; the server keeps just its hash.
    dev_out(200, array_merge(dev_status(), ['token' => $token, 'message' => 'New sync token created. Copy it now — it will not be shown again, and the old token (if any) no longer works.']));
}

if ($action === 'sync_request') {
    $pub = membership_sync_public();
    if (empty($pub['tokenSet'])) dev_out(409, ['ok' => false, 'error' => 'There is no sync token, so the club computer cannot be asked to sync. Create a sync token first.']);
    if (!membership_sync_request_set()) dev_out(500, ['ok' => false, 'error' => 'Could not record the request.']);
    dev_out(200, array_merge(dev_status(), ['message' => 'Sync requested. The club computer checks every few minutes and will run it when it next checks.']));
}

if ($action === 'sync_token_revoke') {
    if (!membership_sync_token_revoke()) dev_out(500, ['ok' => false, 'error' => 'Could not revoke the token.']);
    dev_out(200, array_merge(dev_status(), ['message' => 'Sync token revoked. The automatic data import is switched off until a new token is created.']));
}

if ($action === 'save_settings') {
    $changes = [];
    $schedKeys = ['syncEnabled', 'syncFrequency', 'syncTime', 'syncStart', 'syncEnd'];
    foreach ($schedKeys as $k) {
        if (!array_key_exists($k, $body)) continue;
        if (!membership_setting_valid($k, $body[$k])) dev_out(422, ['ok' => false, 'error' => 'That import schedule setting is not valid (' . $k . ').']);
        $changes[$k] = $body[$k];
    }
    if (array_intersect_key($changes, array_flip($schedKeys))) {
        $merged = array_merge(membership_settings_read(), $changes);
        if ($merged['syncStart'] !== '' && $merged['syncEnd'] !== '' && $merged['syncEnd'] < $merged['syncStart']) dev_out(422, ['ok' => false, 'error' => 'The end date must be on or after the start date.']);
    }
    foreach (['renewalStart', 'renewalEnd', 'autoRenewDate', 'renewalSnapshot'] as $k) {
        if (!isset($body[$k])) continue;
        if (!membership_valid_mmdd($body[$k])) dev_out(422, ['ok' => false, 'error' => 'Choose a valid month and day for the ' . ($k === 'renewalStart' ? 'renewal start' : ($k === 'renewalEnd' ? 'renewal end' : ($k === 'renewalSnapshot' ? 'membership renew snapshot' : 'new member auto renewal'))) . ' (February 29 is not allowed).']);
        $changes[$k] = $body[$k];
    }
    if (array_key_exists('renewalYears', $body)) {
        if (!membership_setting_valid('renewalYears', $body['renewalYears'])) dev_out(422, ['ok' => false, 'error' => 'Choose valid months and days for the by-year renewal dates (February 29 is not allowed).']);
        $changes['renewalYears'] = array_map(function ($d) { return ['start' => $d['start'], 'end' => $d['end']]; }, $body['renewalYears']);
    }
    if (!$changes) dev_out(422, ['ok' => false, 'error' => 'Nothing to save.']);
    $saved = membership_settings_update($changes);
    if (!$saved) dev_out(500, ['ok' => false, 'error' => 'Could not save the settings. Nothing was changed.']);
    dev_out(200, array_merge(dev_status(), ['message' => array_intersect_key($changes, array_flip($schedKeys)) ? 'Import schedule saved. The club computer checks about every 5 minutes and follows it.' : 'Renewal dates saved. Everyone sees them on their next page load.']));
}

if ($action === 'change_dev_password') {
    $new = (string)($body['newPassword'] ?? '');
    $problem = membership_password_problem($new);
    if ($problem !== '') dev_out(422, ['ok' => false, 'error' => $problem]);
    $saved = membership_auth_update(['devHash' => membership_hash_password($new)]);
    if (!$saved) dev_out(500, ['ok' => false, 'error' => 'Could not save the new password. Nothing was changed.']);
    dev_out(200, array_merge(dev_status(), ['message' => 'Developer password changed.']));
}

dev_out(400, ['ok' => false, 'error' => 'Unknown request.']);
