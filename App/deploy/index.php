<?php
// The login gate and the live data-stitching template, same design as the
// CarShow app's index.php: serves _login.html until the PHP session is
// authenticated, then reads app-bundle.html (a copy of the built
// App/ETCCMembership.html, uploaded by ftp-deploy.sh) and injects the
// current members-data.json and import log as an inline boot script. A new
// member import is live on the next page load with no rebuild or redeploy.
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');

// $PASSWORD_HASH comes from secrets.php (gitignored — see secrets.example.php).
require __DIR__ . '/secrets.php';
require __DIR__ . '/lib.php';
// The monthly Reeder email (Admin -> Reeder Rewards) runs here when due, after the page has gone out to the visitor.
register_shutdown_function(function () {
    if (function_exists('fastcgi_finish_request')) @fastcgi_finish_request();
    membership_reeder_run_schedule();
});
membership_session_start();

if ($_SERVER['REQUEST_METHOD'] === 'POST' && ($_POST['action'] ?? '') === 'login') {
    header('Content-Type: application/json');
    $ip = (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown');
    $wait = membership_login_lockout_remaining($ip);
    if ($wait > 0) {
        http_response_code(429);
        header('Retry-After: ' . $wait);
        echo json_encode(['success' => false, 'locked' => true, 'retryAfter' => $wait]);
        exit;
    }
    $pw = (string)($_POST['password'] ?? '');
    $ok = membership_verify_password($pw, membership_site_hash()) || membership_dev_password_login_ok($pw);
    membership_login_record($ip, $ok);
    if ($ok) {
        membership_login_success();
        echo json_encode(['success' => true]);
    } else {
        http_response_code(401);
        echo json_encode(['success' => false]);
    }
    exit;
}

// A render link (?render=TOKEN), made only for the Dashboard email: the club computer's Chrome opens it to take the
// screenshot. The token exists only while a Dashboard email is being made (15 minutes at most), is stored as a hash and is
// cleared when the run ends; same throttle idea as the access link.
if (!membership_is_authenticated() && isset($_GET['render'])) {
    $ip = (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown');
    if (membership_login_lockout_remaining('render:' . $ip) === 0) {
        $ok = membership_dashmail_render_ok((string)$_GET['render']);
        membership_login_record('render:' . $ip, $ok);
        if ($ok) {
            membership_login_success('render');
            header('Location: ' . strtok($_SERVER['REQUEST_URI'], '?'));
            exit;
        }
    }
}

// A member access link (?access=TOKEN): signs in at the normal level, same throttle as the password, then
// redirects to drop the token from the URL/history/Referer header. Success also plants the long-lived
// "remembered browser" cookie, so the SAME plain link works again later with no token in the URL at all.
if (!membership_is_authenticated() && isset($_GET['access'])) {
    $ip = (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown');
    $wait = membership_login_lockout_remaining('access:' . $ip);
    if ($wait === 0) {
        $token = (string)$_GET['access'];
        $label = membership_access_check($token);
        membership_login_record('access:' . $ip, $label !== false);
        if ($label !== false) {
            membership_login_success('link:' . $label);
            membership_reeder_notify($GLOBALS['membership_access_last_member'] ?? null);
            membership_access_cookie_set($token);
            header('Location: ' . strtok($_SERVER['REQUEST_URI'], '?'));
            exit;
        }
    }
}

// No token in the URL, but the browser already carries the remembered-browser cookie from an earlier visit:
// same check, same throttle, just a different place the secret came from. A revoked link's cookie fails here
// exactly the same way it would as a URL token.
if (!membership_is_authenticated() && isset($_COOKIE[MEMBERSHIP_ACCESS_COOKIE])) {
    $ip = (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown');
    $wait = membership_login_lockout_remaining('access:' . $ip);
    if ($wait === 0) {
        $label = membership_access_check((string)$_COOKIE[MEMBERSHIP_ACCESS_COOKIE]);
        if ($label !== false) {
            membership_login_record('access:' . $ip, true);
            membership_login_success('link:' . $label);
            membership_reeder_notify($GLOBALS['membership_access_last_member'] ?? null);
        } else {
            membership_access_cookie_clear(); // stale/revoked -- stop sending it on every future request
        }
    }
}

if (!membership_is_authenticated()) {
    readfile(__DIR__ . '/_login.html');
    exit;
}

header('Content-Type: text/html; charset=utf-8');

$bundle = @file_get_contents(__DIR__ . '/app-bundle.html');
if ($bundle === false) {
    http_response_code(500);
    echo 'app-bundle.html is missing on the server — run deploy/ftp-deploy.sh (after node build.js) to upload it.';
    exit;
}

$data = membership_read_json(membership_members_file(), []);
$members = isset($data['members']) && is_array($data['members']) ? $data['members'] : [];
$importLog = array_reverse(membership_read_json(membership_import_log_file(), []));

$siteConfig = ['importUrl' => 'members-import.php', 'logoutUrl' => 'logout.php', 'developerUrl' => 'developer.php', 'csrf' => membership_csrf_token()];
$siteConfigScript = "<script>window.__membershipSite = " . membership_safe_inline_json($siteConfig) . ";</script>\n";
$bundle = str_replace('<head>', "<head>\n" . $siteConfigScript, $bundle);

$bootScript = "\n<script>\n(function(){\n  function boot(){\n" .
    "    window.__membership.ingestMembers(" . membership_safe_inline_json($members) . ", " .
    membership_safe_inline_json($data['importedAt'] ?? null) . ");\n" .
    "    window.__membership.ingestImportLog(" . membership_safe_inline_json($importLog) . ");\n" .
    "    window.__membership.ingestSnapshots(" . membership_safe_inline_json(array_map(function ($sn) { unset($sn['keys']); return $sn; }, membership_snapshots())) . ");\n" .
    "    window.__membership.ingestReeder(" . membership_safe_inline_json(array_map(function ($r) { return ['memberNumber' => $r['memberNumber'] ?? '', 'addedAt' => $r['addedAt'] ?? null, 'optedOutAt' => $r['optedOutAt'] ?? null, 'statusChangedAt' => $r['statusChangedAt'] ?? max($r['addedAt'] ?? '', $r['optedOutAt'] ?? '')]; }, membership_reeder_rows())) . ");\n" .
    "    window.__membership.ingestNotLoggedIn(" . membership_safe_inline_json(membership_nli_read()) . ");\n" .
    "    window.__membership.ingestAccessReport(" . membership_safe_inline_json(membership_access_report()) . ");
" .
    "    window.__membership.ingestSync(" . membership_safe_inline_json(membership_sync_public()) . ");\n" .
    "    window.__membership.ingestSettings(" . membership_safe_inline_json(membership_settings_read()) . ");\n" .
    "  }\n  if (document.readyState === \"loading\") document.addEventListener(\"DOMContentLoaded\", boot);\n  else boot();\n})();\n</script>\n";
$bundle = str_replace('</body>', $bootScript . '</body>', $bundle);

echo $bundle;
