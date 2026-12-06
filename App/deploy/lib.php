<?php
// Shared helpers for index.php, members-import.php and member-import-history.php.
// Same patterns as the CarShow app's lib.php: lock-guarded JSON read/write and
// safe inline-<script> JSON encoding, plus the membership CSV parser.

function membership_members_file() {
    return __DIR__ . '/members-data.json';
}

function membership_import_log_file() {
    return __DIR__ . '/member-import-history.json';
}

function membership_read_json($file, $default = []) {
    if (!is_file($file)) return $default;
    $raw = file_get_contents($file);
    $decoded = $raw ? json_decode($raw, true) : null;
    return is_array($decoded) ? $decoded : $default;
}

// Atomic replace: encode first (nothing is touched if that fails), write a
// temp file next to the target, then rename() over it. Readers see either
// the old file or the new one, never an empty or half-written one. Temp
// names end in .json so .htaccess blocks them too.
function membership_write_json($file, $value) {
    $json = json_encode($value, JSON_PRETTY_PRINT | JSON_INVALID_UTF8_SUBSTITUTE);
    if ($json === false) return false;
    $tmp = $file . '.' . bin2hex(random_bytes(6)) . '.tmp.json';
    if (file_put_contents($tmp, $json) !== strlen($json) || !rename($tmp, $file)) {
        @unlink($tmp);
        return false;
    }
    return true;
}

// Runs $fn while holding an exclusive lock on a sidecar lock file, so
// read-modify-write cycles on $file don't interleave.
function membership_with_lock($file, $fn) {
    $fh = fopen(preg_replace('/\.json$/', '', $file) . '.lock.json', 'c');
    if (!$fh || !flock($fh, LOCK_EX)) {
        if ($fh) fclose($fh);
        return false;
    }
    try {
        return $fn();
    } finally {
        flock($fh, LOCK_UN);
        fclose($fh);
    }
}

function membership_append_json_list($file, $record) {
    return membership_with_lock($file, function () use ($file, $record) {
        $list = membership_read_json($file, []);
        $list[] = $record;
        return membership_write_json($file, $list);
    });
}

// ---- Login throttling: 5 failures within 15 minutes from one IP locks that
// IP out for 15 minutes. State lives in login-attempts.json (denied by
// .htaccess, never deployed).
const MEMBERSHIP_LOGIN_MAX_FAILURES = 5;
const MEMBERSHIP_LOGIN_WINDOW = 900;

function membership_login_attempts_file() {
    return __DIR__ . '/login-attempts.json';
}

// Seconds until $ip may try again, or 0 if it isn't locked out.
function membership_login_lockout_remaining($ip, $now = null) {
    $now = $now ?? time();
    $all = membership_read_json(membership_login_attempts_file(), []);
    $rec = $all[$ip] ?? null;
    if (!$rec || count($rec['failures'] ?? []) < MEMBERSHIP_LOGIN_MAX_FAILURES) return 0;
    $until = max($rec['failures']) + MEMBERSHIP_LOGIN_WINDOW;
    return max(0, $until - $now);
}

// Records a failure (or clears the IP's history on success). Old entries
// for every IP are pruned so the file stays small.
function membership_login_record($ip, $success, $now = null) {
    $now = $now ?? time();
    $file = membership_login_attempts_file();
    membership_with_lock($file, function () use ($file, $ip, $success, $now) {
        $all = membership_read_json($file, []);
        foreach ($all as $k => $rec) {
            $recent = array_values(array_filter($rec['failures'] ?? [], function ($t) use ($now) {
                return $t > $now - MEMBERSHIP_LOGIN_WINDOW;
            }));
            if ($recent) $all[$k]['failures'] = $recent; else unset($all[$k]);
        }
        if ($success) unset($all[$ip]);
        else $all[$ip]['failures'][] = $now;
        return membership_write_json($file, $all);
    });
}

// JSON safe to drop inside an inline <script>: no "</script" and no raw
// U+2028/U+2029 line terminators. Invalid UTF-8 is substituted rather than
// failing, so the boot script is always valid JavaScript.
function membership_safe_inline_json($value) {
    $json = json_encode($value, JSON_INVALID_UTF8_SUBSTITUTE);
    if ($json === false) $json = 'null';
    $json = str_replace(["\xE2\x80\xA8", "\xE2\x80\xA9"], ['\\u2028', '\\u2029'], $json);
    $json = str_ireplace('</script', '<\\/script', $json);
    return $json;
}

// ---- Sessions: HttpOnly + SameSite cookie (Secure over HTTPS) and an idle
// timeout, so a forgotten browser tab doesn't stay logged in indefinitely.
const MEMBERSHIP_SESSION_IDLE = 28800; // 8 hours

function membership_session_start() {
    $https = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
    session_set_cookie_params(['lifetime' => 0, 'path' => '/', 'secure' => $https, 'httponly' => true, 'samesite' => 'Lax']);
    session_start();
    $now = time();
    if (isset($_SESSION['membership_last_seen']) && $now - $_SESSION['membership_last_seen'] > MEMBERSHIP_SESSION_IDLE) {
        session_unset();
        session_destroy();
        session_start();
    }
    $_SESSION['membership_last_seen'] = $now;
}

function membership_csrf_token() {
    if (empty($_SESSION['membership_csrf'])) $_SESSION['membership_csrf'] = bin2hex(random_bytes(16));
    return $_SESSION['membership_csrf'];
}

// ---- Data directory: snapshots, rejected-row files. Denied to HTTP both by
// the app .htaccess (every .json) and by its own .htaccess written here.
function membership_data_dir($sub = '') {
    $dir = __DIR__ . '/data' . ($sub !== '' ? '/' . $sub : '');
    if (!is_dir($dir)) {
        @mkdir($dir, 0755, true);
        $root = __DIR__ . '/data/.htaccess';
        if (!is_file($root)) @file_put_contents($root, "Require all denied\n<IfModule !mod_authz_core.c>\n  Deny from all\n</IfModule>\n");
    }
    return $dir;
}

// ---- Import validation. The browser already parsed and checked the CSV; this
// is the server's own pass so nothing malformed or oversized is ever stored.
const MEMBERSHIP_MAX_MEMBERS = 20000;
const MEMBERSHIP_MAX_FIELD_LEN = 500;

function membership_tracked_fields() {
    return ['memberNumber', 'primaryMemberNumber', 'memberLevel', 'lastName', 'firstName', 'middleInitial', 'spouseFirstName',
        'spouseLastName', 'email', 'phone', 'cellPhone', 'address', 'address2', 'city', 'state', 'zip', 'country',
        'membershipType', 'status', 'joinDate', 'expirationDate', 'lastRenewalDate', 'autoRenew', 'company', 'year', 'model', 'color'];
}

function membership_date_fields() {
    return ['joinDate', 'expirationDate', 'lastRenewalDate'];
}

function membership_clean_str($v) {
    $s = is_scalar($v) ? (string)$v : '';
    $s = str_replace("\0", '', $s);
    if (!preg_match('//u', $s)) $s = mb_convert_encoding($s, 'UTF-8', 'UTF-8');
    return mb_substr(trim($s), 0, MEMBERSHIP_MAX_FIELD_LEN);
}

// Returns a sanitized member record, or a string describing why it was refused.
function membership_validate_member($m) {
    if (!is_array($m)) return 'Not a member record.';
    $out = [];
    foreach (membership_tracked_fields() as $f) $out[$f] = membership_clean_str($m[$f] ?? '');
    foreach (membership_date_fields() as $f) {
        $out[$f . 'Raw'] = membership_clean_str($m[$f . 'Raw'] ?? '');
        if ($out[$f] !== '' && (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $out[$f], $d) || !checkdate((int)$d[2], (int)$d[3], (int)$d[1]))) {
            return "Invalid date in $f.";
        }
    }
    if ($out['lastName'] === '' && $out['firstName'] === '') return 'No first or last name.';
    $key = membership_clean_str($m['key'] ?? '');
    if ($key === '') return 'Missing record key.';
    $out['key'] = $key;
    $out['household'] = membership_clean_str($m['household'] ?? '') ?: $key;
    $out['isRole'] = !empty($m['isRole']);
    $flags = [];
    foreach ((is_array($m['flags'] ?? null) ? $m['flags'] : []) as $fl) { $c = membership_clean_str($fl); if ($c !== '') $flags[] = $c; }
    $out['flags'] = array_slice($flags, 0, 20);
    $fields = [];
    if (is_array($m['fields'] ?? null)) {
        foreach (array_slice($m['fields'], 0, 100, true) as $k => $v) {
            $k = membership_clean_str($k);
            if ($k === '' || in_array(strtolower(str_replace([' ', '-'], '_', $k)), ['login_name', 'date_of_birth', 'spouse_birthday', 'anniversary', 'gender', 'pronoun_name'], true)) continue;
            $fields[$k] = membership_clean_str($v);
        }
    }
    $out['fields'] = $fields;
    return $out;
}

function membership_fingerprint($m) {
    $vals = [];
    foreach (membership_tracked_fields() as $f) $vals[] = (string)($m[$f] ?? '');
    return md5(json_encode($vals, JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE));
}

// Applies an import to the stored roster. "full": the file is the whole
// roster. "partial": merge by key. Members absent from a full file are
// counted (notInFile) but never marked resigned — they simply are not in the
// current roster; earlier snapshots still record them.
function membership_apply_import($current, $incoming, $mode) {
    $byKey = [];
    foreach ($current as $m) $byKey[$m['key'] ?? ''] = $m;
    $added = $updated = $unchanged = 0;
    $seen = [];
    foreach ($incoming as $m) {
        $seen[$m['key']] = true;
        if (!isset($byKey[$m['key']])) $added++;
        elseif (membership_fingerprint($byKey[$m['key']]) === membership_fingerprint($m)) $unchanged++;
        else $updated++;
    }
    $notInFile = 0;
    if ($mode === 'full') {
        foreach ($byKey as $k => $_) if (!isset($seen[$k])) $notInFile++;
        $roster = $incoming;
    } else {
        $order = array_keys($byKey);
        foreach ($incoming as $m) { if (!isset($byKey[$m['key']])) $order[] = $m['key']; $byKey[$m['key']] = $m; }
        $roster = [];
        foreach ($order as $k) $roster[] = $byKey[$k];
    }
    return ['roster' => $roster, 'added' => $added, 'updated' => $updated, 'unchanged' => $unchanged, 'notInFile' => $notInFile];
}

// What the Reports tab may treat as "a member" in a snapshot: active, non-role.
function membership_snapshot_summary($roster, $id, $mode, $sourceFile, $counts, $rejectedCount) {
    $keys = [];
    $singles = 0;
    $couples = 0;
    $renewalRows = []; // [expiration, joined] per non-role record, for the Renewals tab's trend line
    foreach ($roster as $m) {
        if (empty($m['isRole']) && !empty($m['expirationDate'])) $renewalRows[] = [(string)$m['expirationDate'], (string)($m['joinDate'] ?? '')];
        if (!empty($m['isRole']) || strcasecmp($m['status'] ?? '', 'Active') !== 0) continue;
        $keys[] = $m['key'];
        // Club definition: households = single members + (couple members / 2).
        if (stripos((string)($m['membershipType'] ?? ''), 'couple') !== false) $couples++; else $singles++;
    }
    date_default_timezone_set('America/New_York');
    return [
        'id' => $id, 'date' => date('Y-m-d'), 'at' => gmdate('c'), 'mode' => $mode, 'sourceFile' => $sourceFile,
        'rows' => count($roster), 'people' => count($keys), 'singles' => $singles, 'couples' => $couples,
        'households' => $singles + $couples / 2,
        'added' => $counts['added'], 'updated' => $counts['updated'], 'unchanged' => $counts['unchanged'],
        'notInFile' => $counts['notInFile'], 'rejected' => $rejectedCount, 'keys' => $keys,
        'renewalRows' => $renewalRows,
    ];
}

function membership_snapshots() {
    $dir = membership_data_dir('snapshots');
    $out = [];
    foreach (glob($dir . '/*.json') ?: [] as $f) {
        if (substr($f, -9) === '.tmp.json' || substr($f, -10) === '.lock.json') continue;
        $s = membership_read_json($f, null);
        if ($s && isset($s['id'])) $out[] = $s;
    }
    usort($out, function ($a, $b) { return strcmp($a['id'], $b['id']); });
    return array_slice($out, -120);
}

// CSV cell safe against spreadsheet formula injection.
function membership_csv_cell($v) {
    $s = (string)$v;
    if ($s !== '' && strpos("=+-@\t\r", $s[0]) !== false) $s = "'" . $s;
    return (strpbrk($s, "\",\r\n") !== false) ? '"' . str_replace('"', '""', $s) . '"' : $s;
}


// ---- Passwords --------------------------------------------------------------
// The website login hash comes from secrets.php until the Developer menu
// changes it; after that data/auth.json (denied to HTTP) overrides it. The
// developer password starts as the hash below (the owner's initial password,
// which the Developer menu warns about until it is changed) and is then
// stored in data/auth.json. Only hashes are ever stored.
const MEMBERSHIP_DEV_DEFAULT_HASH = '$6$fe4930a259b7e006$9/Cydo7OnSprM1nAvJQVBMtQvcGJ1v3PXEgXoilHU0QSpDycyJ0pICDch2tM1HmsAtuYXJnPwgo4hixJjlzqV/';
const MEMBERSHIP_DEV_IDLE = 1800; // developer unlock lasts 30 idle minutes
const MEMBERSHIP_PASSWORD_MIN = 8;
const MEMBERSHIP_PASSWORD_MAX = 200;

function membership_auth_file() {
    return membership_data_dir() . '/auth.json';
}

function membership_auth_read() {
    return membership_read_json(membership_auth_file(), []);
}

// Readable random password (no 0/O/1/l/I) for the FTP-triggered recovery flow.
function membership_generate_password($len = 14) {
    $chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    $out = '';
    for ($i = 0; $i < $len; $i++) $out .= $chars[random_int(0, strlen($chars) - 1)];
    return $out;
}

function membership_hash_password($pw) {
    return crypt($pw, '$6$rounds=50000$' . bin2hex(random_bytes(8)) . '$');
}

function membership_verify_password($pw, $hash) {
    $pw = (string)$pw;
    if ($pw === '' || !is_string($hash) || strlen($hash) < 20) return false;
    return hash_equals($hash, crypt($pw, $hash));
}

function membership_site_hash() {
    global $PASSWORD_HASH;
    $a = membership_auth_read();
    return $a['siteHash'] ?? ($PASSWORD_HASH ?? '');
}

function membership_dev_hash() {
    $a = membership_auth_read();
    return $a['devHash'] ?? MEMBERSHIP_DEV_DEFAULT_HASH;
}

// Returns an error message, or '' if the new password is acceptable.
function membership_password_problem($pw) {
    $len = mb_strlen((string)$pw);
    if ($len < MEMBERSHIP_PASSWORD_MIN) return 'Use at least ' . MEMBERSHIP_PASSWORD_MIN . ' characters.';
    if ($len > MEMBERSHIP_PASSWORD_MAX) return 'That password is too long.';
    return '';
}

// Merges $changes into auth.json under a lock. Changing the website password
// bumps siteVersion, which signs out every other browser session.
function membership_auth_update($changes) {
    $file = membership_auth_file();
    return membership_with_lock($file, function () use ($file, $changes) {
        $a = membership_read_json($file, []);
        if (isset($changes['siteHash'])) $a['siteVersion'] = (int)($a['siteVersion'] ?? 0) + 1;
        foreach ($changes as $k => $v) $a[$k] = $v;
        $a['updatedAt'] = gmdate('c');
        return membership_write_json($file, $a) ? $a : false;
    });
}

function membership_site_version() {
    $a = membership_auth_read();
    return (int)($a['siteVersion'] ?? 0);
}

function membership_login_success($via = 'password') {
    session_regenerate_id(true);
    $_SESSION['membership_authenticated'] = true;
    $_SESSION['membership_auth_version'] = membership_site_version();
    $_SESSION['membership_auth_via'] = $via; // 'password' or a member-access link's label, for the dashboard
    if ($via !== 'render') membership_access_log('website_login', strpos($via, 'link:') === 0 ? substr($via, 5) : 'Shared password', strpos($via, 'link:') === 0 ? 'Personal link' : 'Password');
}

// ---- Member access links: a named, revocable link (?access=TOKEN) that signs a member straight into the
// website without the shared password -- for a member whose identity was already confirmed elsewhere (e.g.
// a page only logged-in members can reach on the club's ClubExpress site). Only each token's SHA-256 hash is
// stored, the same as the password-reset tokens; a leaked or revoked link affects only the one member it was
// made for. Access links sign in at the normal (non-Developer) level and never grant the Developer menu.

// ---- Permissions: a general, extensible system for approving members for a specific capability -- e.g. the
// no-password "Website login" flow below, and whatever is added later. A permission is never inferred from
// anything a browser or ClubExpress page sends; it is only ever a deliberate, visible, revocable admin action
// here. Each permission's approved members are tracked by MEMBER NUMBER (not email), so approval survives a
// member's email changing on a later ClubExpress import -- the email is always looked up live from the roster.
// The four site permissions are built in (they can be renamed, not deleted); any others are added from Developer -> Permissions
// and stored in data/permission-defs.json as [{key, label}].
// Four built-in permissions, one per club website. A personal link made under a permission signs the member in to THAT
// website only (website_login = this Membership Manager; the key is unchanged from when it was called "Website Login").
const MEMBERSHIP_BUILTIN_PERMISSIONS = ['website_login' => 'Membership Manager', 'carshow' => 'Car Show Manager',
    'sam' => 'Silent Auction Manager (SAM)', 'vettefest' => 'Vette Fest Manager', 'all_sites' => 'All Websites'];
// 'all_sites' is the fifth: one link that works for all four websites (see membership_access_check).
const MEMBERSHIP_ALL_SITE_KEYS = ['website_login', 'carshow', 'sam', 'vettefest'];

// Where each permission's link opens. The other sites verify the link with sso-verify.php and give a READ-ONLY session.
const MEMBERSHIP_PERMISSION_SITES = ['carshow' => 'https://etccapps.com/apps/carshow/', 'sam' => 'https://etccapps.com/apps/sam/',
    'vettefest' => 'https://etccapps.com/apps/vettefest/'];

// The address a member's personal link starts from (this site for Membership Manager and for any custom permission).
// Every address a link made under $key opens, as [label => address]: one for a single site, all four for All Websites.
function membership_permission_site_urls($key) {
    $perms = membership_permissions();
    if ($key === 'all_sites') {
        $out = [];
        foreach (MEMBERSHIP_ALL_SITE_KEYS as $k) $out[$perms[$k] ?? $k] = membership_permission_site_url($k);
        return $out;
    }
    return [($perms[$key] ?? $key) => membership_permission_site_url($key)];
}

// The lines of an email that tell a member where to use their link.
function membership_link_text($key, $token) {
    $urls = membership_permission_site_urls($key);
    if (count($urls) === 1) return reset($urls) . '?access=' . $token;
    $lines = [];
    foreach ($urls as $label => $url) $lines[] = $label . ":\n" . $url . '?access=' . $token;
    return implode("\n\n", $lines);
}

function membership_permission_site_url($key) {
    return MEMBERSHIP_PERMISSION_SITES[$key] ?? membership_reset_base_url('');
}

function membership_permission_defs_file() { return membership_data_dir() . '/permission-defs.json'; }

// key => label for every permission that currently exists.
function membership_permissions() {
    $out = MEMBERSHIP_BUILTIN_PERMISSIONS;
    $rows = membership_read_json(membership_permission_defs_file(), []);
    if (is_array($rows)) {
        foreach ($rows as $r) {
            $k = (string)($r['key'] ?? '');
            if ($k !== '' && preg_match('/^[a-z0-9_]+$/', $k) && trim((string)($r['label'] ?? '')) !== '') $out[$k] = (string)$r['label'];
        }
    }
    return $out;
}

// Adds a permission (key null -> made from the label) or renames an existing one (key given). Returns
// [key, errorMessage]; errorMessage is '' on success.
function membership_permission_define($key, $label) {
    $label = trim(preg_replace('/\s+/', ' ', (string)$label));
    if ($label === '' || strlen($label) > 60) return [null, 'Give the permission a name (up to 60 characters).'];
    $file = membership_permission_defs_file();
    $result = [null, 'Could not save that change.'];
    membership_with_lock($file, function () use ($file, $key, $label, &$result) {
        $rows = membership_read_json($file, []);
        if (!is_array($rows)) $rows = [];
        $all = membership_permissions();
        foreach ($all as $k => $l) {
            if ($k !== $key && strcasecmp($l, $label) === 0) { $result = [null, 'A permission with that name already exists.']; return false; }
        }
        if ($key !== null) {
            if (!isset($all[$key])) { $result = [null, 'Unknown permission.']; return false; }
            $found = false;
            foreach ($rows as &$r) { if (($r['key'] ?? '') === $key) { $r['label'] = $label; $found = true; } }
            unset($r);
            if (!$found) $rows[] = ['key' => $key, 'label' => $label];
        } else {
            $base = trim(preg_replace('/[^a-z0-9]+/', '_', strtolower($label)), '_');
            if ($base === '') $base = 'permission';
            $base = substr($base, 0, 40);
            $key = $base; $n = 2;
            while (isset($all[$key])) { $key = $base . '_' . $n++; }
            $rows[] = ['key' => $key, 'label' => $label];
        }
        if (!membership_write_json($file, $rows)) return false;
        $result = [$key, ''];
        return true;
    });
    return $result;
}

// Deletes a custom permission: its definition, its approved list, and every sign-in link it issued.
function membership_permission_delete($key) {
    if (isset(MEMBERSHIP_BUILTIN_PERMISSIONS[$key]) || !isset(membership_permissions()[$key])) return false;
    $file = membership_permission_defs_file();
    $ok = membership_with_lock($file, function () use ($file, $key) {
        $rows = membership_read_json($file, []);
        $kept = array_values(array_filter(is_array($rows) ? $rows : [], function ($r) use ($key) { return ($r['key'] ?? '') !== $key; }));
        return membership_write_json($file, $kept) ? true : false;
    });
    if (!$ok) return false;
    $pf = membership_permission_file($key);
    if (is_file($pf)) @unlink($pf);
    $af = membership_access_file();
    membership_with_lock($af, function () use ($af, $key) {
        $rows = membership_access_read();
        foreach ($rows as &$r) { if (($r['permission'] ?? null) === $key) $r['revoked'] = true; }
        unset($r);
        return membership_write_json($af, $rows) ? true : false;
    });
    return true;
}

function membership_permission_file($key) {
    return membership_data_dir() . '/permission-' . preg_replace('/[^a-z0-9_]/', '', (string)$key) . '.json';
}

function membership_permission_read($key) {
    $rows = membership_read_json(membership_permission_file($key), []);
    return is_array($rows) ? $rows : [];
}

// Joined with the live roster so the Admin menu always shows each member's current name/email, never a stale copy.
// Members no longer in the roster (left the club) are skipped. A revoked entry stays in the list (revoked = true) until
// it is deleted; pass $includeRevoked = false for "who has access right now".
function membership_permission_list($key, $includeRevoked = false) {
    $byNumber = [];
    foreach (membership_roster() as $m) {
        if (!empty($m['memberNumber'])) $byNumber[(string)$m['memberNumber']] = $m;
    }
    $out = [];
    foreach (membership_permission_read($key) as $r) {
        $revoked = !empty($r['revokedAt']);
        if ($revoked && !$includeRevoked) continue;
        $m = $byNumber[(string)$r['memberNumber']] ?? null;
        if (!$m) continue;
        $out[] = ['memberNumber' => $r['memberNumber'], 'name' => trim(($m['firstName'] ?? '') . ' ' . ($m['lastName'] ?? '')),
            'email' => $m['email'] ?? '', 'addedAt' => $r['addedAt'], 'revoked' => $revoked, 'revokedAt' => $r['revokedAt'] ?? null];
    }
    return $out;
}

// Approves a member (or re-approves one whose access was revoked).
function membership_permission_approve($key, $memberNumber) {
    $memberNumber = trim((string)$memberNumber);
    if (!isset(membership_permissions()[$key]) || $memberNumber === '') return false;
    $file = membership_permission_file($key);
    return membership_with_lock($file, function () use ($file, $memberNumber) {
        $rows = membership_read_json($file, []);
        foreach ($rows as &$r) {
            if ((string)$r['memberNumber'] !== $memberNumber) continue;
            if (empty($r['revokedAt'])) return true; // already approved
            unset($r['revokedAt']);
            $r['addedAt'] = gmdate('c');
            return membership_write_json($file, $rows) ? true : false;
        }
        unset($r);
        $rows[] = ['memberNumber' => $memberNumber, 'addedAt' => gmdate('c')];
        return membership_write_json($file, $rows) ? true : false;
    });
}

// Revokes access but leaves the entry in the list (marked revoked), and kills any sign-in link this permission issued
// for the member (self-service links are tagged with the member number + permission; see membership_access_create).
function membership_permission_revoke($key, $memberNumber) {
    $memberNumber = trim((string)$memberNumber);
    $file = membership_permission_file($key);
    $ok = membership_with_lock($file, function () use ($file, $memberNumber) {
        $rows = membership_read_json($file, []);
        $found = false;
        foreach ($rows as &$r) {
            if ((string)$r['memberNumber'] === $memberNumber && empty($r['revokedAt'])) { $r['revokedAt'] = gmdate('c'); $found = true; }
        }
        unset($r);
        return $found ? (membership_write_json($file, $rows) ? true : false) : false;
    });
    membership_access_revoke_for_member($memberNumber, $key);
    return $ok;
}

// Removes the entry entirely (revoking access first), along with the member's link records for this permission.
function membership_permission_delete_member($key, $memberNumber) {
    $memberNumber = trim((string)$memberNumber);
    $file = membership_permission_file($key);
    membership_access_revoke_for_member($memberNumber, $key);
    $ok = membership_with_lock($file, function () use ($file, $memberNumber) {
        $rows = membership_read_json($file, []);
        $kept = array_values(array_filter($rows, function ($r) use ($memberNumber) { return (string)$r['memberNumber'] !== $memberNumber; }));
        if (count($kept) === count($rows)) return false;
        return membership_write_json($file, $kept) ? true : false;
    });
    membership_access_delete_for_member($memberNumber, $key);
    return $ok;
}

function membership_permission_check($key, $memberNumber) {
    $memberNumber = trim((string)$memberNumber);
    if ($memberNumber === '') return false;
    foreach (membership_permission_read($key) as $r) {
        if ((string)$r['memberNumber'] === $memberNumber) return empty($r['revokedAt']);
    }
    return false;
}

// Looks up a roster member by email (case-insensitive); returns the member row or null.
// members-data.json's top level is {importedAt, sourceFile, members: [...]}, not the roster array itself --
// this is the one place that unwraps it, so nothing else has to remember the shape.
function membership_roster() {
    $data = membership_read_json(membership_members_file(), []);
    return isset($data['members']) && is_array($data['members']) ? $data['members'] : [];
}

// A couple sharing one household email are two separate roster rows with the same address (normal for this
// club), so a single "the" member for an email does not exist in general -- returns every roster row with it.
function membership_members_by_email($email) {
    $email = trim(strtolower((string)$email));
    if ($email === '') return [];
    $out = [];
    foreach (membership_roster() as $m) {
        if (strtolower((string)($m['email'] ?? '')) === $email) $out[] = $m;
    }
    return $out;
}

function membership_access_file() {
    return membership_data_dir() . '/member-access.json';
}

function membership_access_read() {
    $rows = membership_read_json(membership_access_file(), []);
    return is_array($rows) ? $rows : [];
}

// Everything except the token hash -- safe to show in the Developer menu.
function membership_access_list() {
    return array_values(array_map(function ($r) {
        return ['id' => $r['id'], 'label' => $r['label'], 'createdAt' => $r['createdAt'],
            'lastUsedAt' => $r['lastUsedAt'] ?? null, 'useCount' => $r['useCount'] ?? 0, 'revoked' => !empty($r['revoked']),
            'memberNumber' => $r['memberNumber'] ?? null, 'permission' => $r['permission'] ?? null, 'revokedAt' => $r['revokedAt'] ?? null];
    }, membership_access_read()));
}

// Creates a new link for $label and returns the one-time token, or false.
// $memberNumber/$permission are set when this link was self-issued through the permission request flow, so
// membership_access_revoke_for_member() can find and kill it when that permission is later revoked. An
// admin-created link (Developer -> Member access links) leaves both null and is unaffected by any permission.
function membership_access_create($label, $memberNumber = null, $permission = null) {
    $label = trim((string)$label);
    if ($label === '') return false;
    $token = 'mmaccess_' . bin2hex(random_bytes(24));
    $file = membership_access_file();
    $ok = membership_with_lock($file, function () use ($file, $label, $token, $memberNumber, $permission) {
        $rows = membership_access_read();
        $rows[] = ['id' => bin2hex(random_bytes(8)), 'label' => $label, 'hash' => hash('sha256', $token),
            'memberNumber' => $memberNumber !== null ? (string)$memberNumber : null, 'permission' => $permission,
            'createdAt' => gmdate('c'), 'lastUsedAt' => null, 'useCount' => 0, 'revoked' => false];
        return membership_write_json($file, $rows);
    });
    if ($ok) membership_access_log($permission ?: 'website_login', $label, 'Admin or request form', 'Link created');
    return $ok ? $token : false;
}

// Revokes every (not already revoked) access link that was self-issued for $memberNumber under $permission.
function membership_access_revoke_for_member($memberNumber, $permission) {
    $memberNumber = (string)$memberNumber;
    $file = membership_access_file();
    $hit = [];
    $res = membership_with_lock($file, function () use ($file, $memberNumber, $permission, &$hit) {
        $rows = membership_access_read();
        $changed = false;
        foreach ($rows as &$r) {
            if (($r['memberNumber'] ?? null) === $memberNumber && ($r['permission'] ?? null) === $permission && empty($r['revoked'])) {
                $r['revoked'] = true;
                $r['revokedAt'] = gmdate('c');
                $changed = true;
                $hit[] = (string)($r['label'] ?? '');
            }
        }
        return $changed ? (membership_write_json($file, $rows) ? true : false) : true; // nothing to revoke is not an error
    });
    foreach ($hit as $who) membership_access_log($permission ?: 'website_login', $who, 'Admin', 'Link revoked');
    return $res;
}

// ---- The long-lived "remembered browser" cookie: set once an access link (admin-created or self-issued) has
// been used successfully, so a member doesn't have to keep reopening their link/email -- the SAME plain
// ClubExpress link works every time after that. It carries the same kind of secret as an access link (not the
// session id), scoped to the whole club domain so other sites on it can recognize it too (each one must still
// ask sso-verify.php what it means; nothing trusts the cookie's mere presence as proof of itself).
const MEMBERSHIP_ACCESS_COOKIE = 'mm_access';
const MEMBERSHIP_ACCESS_COOKIE_TTL = 31536000; // ~1 year

function membership_access_cookie_set($token) {
    $https = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
    $host = preg_replace('/[^a-z0-9.\-]/i', '', $_SERVER['HTTP_HOST'] ?? '');
    // Bare host (no leading dot) so this only ever applies to this exact domain, never a different one that
    // happens to share a suffix. Widen deliberately (e.g. to ".etccapps.com") only once every site on the
    // domain is ready to receive this cookie.
    setcookie(MEMBERSHIP_ACCESS_COOKIE, $token, ['expires' => time() + MEMBERSHIP_ACCESS_COOKIE_TTL, 'path' => '/',
        'domain' => $host, 'secure' => $https, 'httponly' => true, 'samesite' => 'Lax']);
}

// ---- Self-service permission request throttle: at most one email per (address, permission) pair every
// 5 minutes, independent of the per-IP login-style lockout in get-access.php -- stops one IP from flooding a
// single member's inbox even while staying under the failed-attempt limit.
const MEMBERSHIP_ACCESS_REQUEST_WAIT = 300;

function membership_access_request_file() {
    return membership_data_dir() . '/access-request-log.json';
}

function membership_access_request_wait($email, $permission) {
    $key = hash('sha256', strtolower(trim((string)$email)) . '|' . $permission);
    $all = membership_read_json(membership_access_request_file(), []);
    return max(0, (int)($all[$key] ?? 0) + MEMBERSHIP_ACCESS_REQUEST_WAIT - time());
}

function membership_access_request_record($email, $permission) {
    $key = hash('sha256', strtolower(trim((string)$email)) . '|' . $permission);
    $file = membership_access_request_file();
    membership_with_lock($file, function () use ($file, $key) {
        $all = membership_read_json($file, []);
        $now = time();
        foreach ($all as $k => $t) { if ($t < $now - MEMBERSHIP_ACCESS_REQUEST_WAIT) unset($all[$k]); } // keep it small
        $all[$key] = $now;
        return membership_write_json($file, $all);
    });
}

function membership_access_cookie_clear() {
    $https = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
    $host = preg_replace('/[^a-z0-9.\-]/i', '', $_SERVER['HTTP_HOST'] ?? '');
    setcookie(MEMBERSHIP_ACCESS_COOKIE, '', ['expires' => time() - 3600, 'path' => '/', 'domain' => $host,
        'secure' => $https, 'httponly' => true, 'samesite' => 'Lax']);
}

function membership_access_revoke($id) {
    $file = membership_access_file();
    $hit = null;
    $res = membership_with_lock($file, function () use ($file, $id, &$hit) {
        $rows = membership_access_read();
        $found = false;
        foreach ($rows as &$r) { if ($r['id'] === $id) { $r['revoked'] = true; $found = true; $hit = $r; } }
        return $found ? (membership_write_json($file, $rows) ? true : false) : false;
    });
    if ($hit) membership_access_log($hit['permission'] ?? 'website_login', (string)($hit['label'] ?? ''), 'Admin', 'Link revoked');
    return $res;
}

// Removes the link's row entirely (it stops working, and disappears from the list).
function membership_access_delete($id) {
    $file = membership_access_file();
    $gone = [];
    $res = membership_with_lock($file, function () use ($file, $id, &$gone) {
        $rows = membership_access_read();
        $kept = array_values(array_filter($rows, function ($r) use ($id, &$gone) { if (($r['id'] ?? '') === $id) { $gone[] = $r; return false; } return true; }));
        if (count($kept) === count($rows)) return false;
        return membership_write_json($file, $kept) ? true : false;
    });
    foreach ($gone as $r) membership_access_log($r['permission'] ?? 'website_login', (string)($r['label'] ?? ''), 'Admin', 'Link deleted');
    return $res;
}

// Removes every link row issued for one member + permission (used by the combined Access Control table).
function membership_access_delete_for_member($memberNumber, $permission) {
    $memberNumber = (string)$memberNumber;
    $file = membership_access_file();
    $gone = [];
    $res = membership_with_lock($file, function () use ($file, $memberNumber, $permission, &$gone) {
        $rows = membership_access_read();
        $kept = array_values(array_filter($rows, function ($r) use ($memberNumber, $permission, &$gone) {
            if (($r['memberNumber'] ?? null) === $memberNumber && ($r['permission'] ?? null) === $permission) { $gone[] = $r; return false; }
            return true;
        }));
        if (count($kept) === count($rows)) return true;
        return membership_write_json($file, $kept) ? true : false;
    });
    foreach ($gone as $r) membership_access_log($permission ?: 'website_login', (string)($r['label'] ?? ''), 'Admin', 'Link deleted');
    return $res;
}

// Checks a token from the URL. Returns the matching row's label on success (and records the use), else false.
// hash_equals on every row keeps the comparison constant-time; the list is small (one row per issued link).
// $site = the permission whose website is asking: this site asks for 'website_login'; sso-verify.php passes the calling site's
// permission. A link works ONLY for the website of the permission it was made under (older links with no permission are
// Membership Manager links).
function membership_access_check($token, $site = 'website_login') {
    if (!is_string($token) || strlen($token) < 20) return false;
    $want = hash('sha256', $token);
    $file = membership_access_file();
    return membership_with_lock($file, function () use ($file, $want) {
        $rows = membership_access_read();
        foreach ($rows as &$r) {
            if (!empty($r['revoked']) || !hash_equals($r['hash'], $want)) continue;
            $own = ($r['permission'] ?? null);
            // A link works only for its own website; an All Websites link works for each of the four.
            if ($own === 'all_sites' ? !in_array($site, MEMBERSHIP_ALL_SITE_KEYS, true) : (($own === null || $own === '') ? $site !== 'website_login' : $own !== $site)) continue;
            $r['lastUsedAt'] = gmdate('c');
            $r['useCount'] = (int)($r['useCount'] ?? 0) + 1;
            membership_write_json($file, $rows);
            $GLOBALS['membership_access_last_member'] = $r['memberNumber'] ?? null; // for the Reeder sign-in notice
            $GLOBALS['access_last_number'] = (string)($r['memberNumber'] ?? '');
            return $r['label'];
        }
        return false;
    });
}

function membership_is_authenticated() {
    return !empty($_SESSION['membership_authenticated'])
        && ($_SESSION['membership_auth_version'] ?? -1) === membership_site_version();
}

function membership_dev_unlocked() {
    return membership_is_authenticated() && ($_SESSION['membership_dev_until'] ?? 0) > time();
}

function membership_dev_touch() {
    $_SESSION['membership_dev_until'] = time() + MEMBERSHIP_DEV_IDLE;
}


// ---- "Forgot password" — the same mechanism as the CarShow app. A public page emails a one-time link to the club's
// admin address (never an address typed into the page); the link opens a page where the NEW password is chosen.
// Two independent resets: the website login password ('site': forgot-password.php / reset-password.php) and the
// developer password ('dev': dev-forgot-password.php / dev-reset-password.php, the first only reachable when logged
// in). Only a SHA-256 hash of each token is stored (data/password-reset.json, data/dev-password-reset.json), and the
// new password's hash goes to data/auth.json like a change made in the Developer menu.
const MEMBERSHIP_RESET_TTL = 86400;       // links are valid 24 hours
const MEMBERSHIP_RESET_RESEND_WAIT = 300; // one email per 5 minutes per password, so the public page cannot flood the admin inbox

function membership_reset_file($kind) {
    return membership_data_dir() . '/' . ($kind === 'dev' ? 'dev-password-reset.json' : 'password-reset.json');
}

// Seconds until another reset email for this password may be sent (0 = allowed now).
function membership_reset_wait($kind) {
    $r = membership_read_json(membership_reset_file($kind), []);
    return max(0, (int)($r['sentAt'] ?? 0) + MEMBERSHIP_RESET_RESEND_WAIT - time());
}

// Creates a new token (replacing any pending one) and returns it, or false if it could not be saved.
function membership_reset_start($kind) {
    $token = bin2hex(random_bytes(32));
    $now = time();
    $ok = membership_write_json(membership_reset_file($kind), ['hash' => hash('sha256', $token), 'expiresAt' => $now + MEMBERSHIP_RESET_TTL, 'sentAt' => $now]);
    return $ok ? $token : false;
}

function membership_reset_valid($kind, $token) {
    $r = membership_read_json(membership_reset_file($kind), []);
    if (empty($r['hash']) || empty($r['expiresAt']) || time() >= (int)$r['expiresAt']) return false;
    return is_string($token) && $token !== '' && hash_equals($r['hash'], hash('sha256', $token));
}

function membership_reset_consume($kind) {
    @unlink(membership_reset_file($kind));
}

function membership_reset_base_url($script) {
    $https = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
    return ($https ? 'https://' : 'http://') . preg_replace('/[^a-z0-9.:\-]/i', '', $_SERVER['HTTP_HOST'] ?? 'localhost') .
        rtrim(dirname($_SERVER['SCRIPT_NAME'] ?? '/'), '/\\') . '/' . $script;
}

// The small standalone page shared by the four forgot/reset pages (same look as the CarShow app's).
function membership_reset_page($heading, $sub, $bodyHtml, $opts = []) {
    header('Content-Type: text/html; charset=utf-8');
    $h = function ($s) { return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); };
    echo '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' .
        '<title>ETCC Membership — ' . $h($heading) . '</title><link rel="icon" type="image/png" href="ETCClogoWhiteBackground.png">' .
        '<style>:root{--red:#b0141e;--red-dark:#7d0e15;--ink:#1a1a1a;--muted:#667085;--line:#e3e6ea;--bg:#f4f6f8;--panel:#fff;--good:#147d3a}' .
        '*{box-sizing:border-box}body{font:15px/1.5 "Segoe UI",Arial,sans-serif;color:var(--ink);background:var(--bg);margin:0;padding:40px 16px}' .
        '.wrap{max-width:440px;margin:0 auto}h1{font-size:20px;text-align:center;margin:0 0 2px}.sub{text-align:center;color:var(--muted);font-size:13px;margin-bottom:22px}' .
        '.panel{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:24px}.form-row{margin:12px 0}label{display:block;font-weight:600;font-size:13px;margin-bottom:4px}' .
        'input[type=password]{width:100%;padding:9px 10px;border:1px solid var(--line);border-radius:7px;font-size:14px;font-family:inherit}' .
        '.btn{background:var(--red);border:1px solid var(--red-dark);color:#fff;padding:11px 18px;border-radius:8px;font-size:15px;font-weight:700;cursor:pointer;width:100%}.btn:hover{background:var(--red-dark)}' .
        '.errors{background:#fff5f5;border-left:4px solid var(--red);border-radius:6px;padding:10px 14px;margin-bottom:14px;color:var(--red-dark);font-size:13px}' .
        ($opts['css'] ?? '') . '.success{color:var(--good);font-weight:600;text-align:center}.back{display:block;text-align:center;margin-top:18px;color:var(--muted);font-size:13px}</style></head><body>' .
        '<div class="wrap">' . ($opts['logoHtml'] ?? '') . '<h1>' . $h($heading) . '</h1><div class="sub">' . $h($sub) . '</div><div class="panel">' . $bodyHtml . '</div>' .
        (isset($opts['back']) && $opts['back'] === false ? '' : '<a class="back" href="index.php">&larr; Back to login</a>') . '</div></body></html>';
    exit;
}

// forgot-password.php / dev-forgot-password.php: email the admin address a reset link.
function membership_forgot_handle($kind) {
    require_once __DIR__ . '/mailer.php';
    $isDev = ($kind === 'dev');
    $heading = $isDev ? 'Forgot Admin Password' : 'Forgot Password';
    $h = function ($s) { return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); };
    if ($isDev) {
        // Gated behind the website's own login (like the CarShow app): reaching the Developer unlock form already
        // requires being logged in, so there is no "locked out of everything" case to rescue here.
        membership_session_start();
        if (!membership_is_authenticated()) {
            membership_reset_page($heading, 'East Tennessee Corvette Club — Membership Manager', '<p>Please <a href="index.php">log in</a> first.</p>');
        }
    }
    $sent = false;
    $errors = [];
    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        $wait = membership_reset_wait($kind);
        if ($wait > 0) {
            $errors[] = 'A reset link was already emailed a moment ago. Check the admin inbox (and its spam folder), or try again in ' . (int)ceil($wait / 60) . ' minute(s).';
        } else {
            $token = membership_reset_start($kind);
            if ($token === false) {
                $errors[] = 'Could not start a password reset right now — please try again in a moment.';
            } else {
                $url = membership_reset_base_url($isDev ? 'dev-reset-password.php' : 'reset-password.php') . '?token=' . $token;
                $what = $isDev ? "Admin password" : "website login password";
                $body = "A reset of the Membership Manager's $what was requested.\n\n" .
                    "Reset it here (link expires in 24 hours):\n" . $url . "\n\n" .
                    "If you didn't request this, you can ignore this email — the link expires on its own and nothing changes until someone opens it.";
                if (membership_send_mail(membership_mail_recipient(), 'ETCC Membership Manager — ' . $what . ' reset requested', $body) === true) {
                    $sent = true;
                } else {
                    membership_reset_consume($kind); // nothing was delivered, so no live link should remain
                    $errors[] = 'Could not send the reset email — email may not be set up (see secrets.php) or the send failed. Ask a developer to reset the password directly (see deploy/README.md).';
                }
            }
        }
    }
    if ($sent) {
        $html = '<p class="success">A reset link has been emailed. Check the club\'s admin inbox — it\'s valid for 24 hours.</p>';
    } else {
        $html = '';
        if ($errors) $html .= '<div class="errors">' . implode('', array_map(function ($e) use ($h) { return '<p style="margin:0">' . $h($e) . '</p>'; }, $errors)) . '</div>';
        $html .= '<p style="text-align:center">This site has one shared ' . ($isDev ? 'admin password' : 'login') . ', so resets go to the club\'s admin email rather than one you\'d type here.</p>' .
            '<form method="post" style="text-align:center"><button type="submit" class="btn">Email a reset link</button></form>';
    }
    membership_reset_page($heading, 'East Tennessee Corvette Club — Membership Manager', $html);
}

// reset-password.php / dev-reset-password.php: the page the emailed link opens, where the new password is chosen.
function membership_reset_handle($kind) {
    $isDev = ($kind === 'dev');
    $heading = $isDev ? 'Reset Admin Password' : 'Reset Password';
    $h = function ($s) { return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); };
    $token = (string)($_GET['token'] ?? $_POST['token'] ?? '');
    $valid = membership_reset_valid($kind, $token);
    $errors = [];
    $done = false;
    if ($_SERVER['REQUEST_METHOD'] === 'POST' && $valid) {
        $pw1 = (string)($_POST['password'] ?? '');
        $pw2 = (string)($_POST['password2'] ?? '');
        $problem = membership_password_problem($pw1);
        if ($problem !== '') {
            $errors[] = $problem;
        } elseif ($pw1 !== $pw2) {
            $errors[] = 'Passwords do not match.';
        } elseif (membership_auth_update([$isDev ? 'devHash' : 'siteHash' => membership_hash_password($pw1)])) {
            membership_reset_consume($kind); // one-time use
            $done = true;
        } else {
            $errors[] = 'Could not save the new password — please try again.';
        }
    }
    if ($done) {
        $html = '<p class="success">' . ($isDev ? 'Admin password changed. Use it to unlock the Admin menu (it also works to log in to the website).' : 'Password changed. You can log in with it now.') . '</p>';
    } elseif (!$valid) {
        $html = '<div class="errors"><p style="margin:0">This reset link is invalid or has expired. Request a new one.</p></div>';
    } else {
        $html = '';
        if ($errors) $html .= '<div class="errors">' . implode('', array_map(function ($e) use ($h) { return '<p style="margin:0">' . $h($e) . '</p>'; }, $errors)) . '</div>';
        $html .= '<form method="post"><input type="hidden" name="token" value="' . $h($token) . '">' .
            '<div class="form-row"><label for="f-pw1">New Password</label><input type="password" id="f-pw1" name="password" required minlength="' . MEMBERSHIP_PASSWORD_MIN . '" autofocus></div>' .
            '<div class="form-row"><label for="f-pw2">Confirm New Password</label><input type="password" id="f-pw2" name="password2" required minlength="' . MEMBERSHIP_PASSWORD_MIN . '"></div>' .
            '<button type="submit" class="btn">Set New Password</button></form>';
    }
    membership_reset_page($heading, 'East Tennessee Corvette Club — Membership Manager', $html);
}



// ---- Club settings edited in the Developer menu (data/settings.json, denied to HTTP).
// Renewal start/end are month-day strings ("10-01", "12-31"); memberships expire on the end date.
function membership_settings_file() {
    return membership_data_dir() . '/settings.json';
}

function membership_settings_defaults() {
    // sync*: when the automatic data import runs. syncStart/syncEnd are Eastern dates (YYYY-MM-DD); '' = no limit.
    return ['renewalStart' => '10-01', 'renewalEnd' => '12-31', 'autoRenewDate' => '10-01', 'renewalSnapshot' => '02-01', 'renewalYears' => [], 'syncEnabled' => true, 'syncFrequency' => 'daily',
        'syncTime' => '06:30', 'syncStart' => '', 'syncEnd' => ''];
}

function membership_valid_mmdd($s) {
    return is_string($s) && preg_match('/^(\d{2})-(\d{2})$/', $s, $m) === 1 && checkdate((int)$m[1], (int)$m[2], 2001);
}

function membership_valid_hhmm($s) {
    return is_string($s) && preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $s) === 1;
}

function membership_valid_ymd($s) {
    return is_string($s) && preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $s, $m) === 1 && checkdate((int)$m[2], (int)$m[3], (int)$m[1]);
}

function membership_setting_valid($k, $v) {
    switch ($k) {
        case 'renewalYears':
            if (!is_array($v)) return false;
            foreach ($v as $yr => $d) {
                if (!preg_match('/^20\d\d$/', (string)$yr) || !is_array($d) || !isset($d['start'], $d['end'])
                    || !membership_valid_mmdd($d['start']) || !membership_valid_mmdd($d['end'])) return false;
            }
            return true;
        case 'syncTime': return membership_valid_hhmm($v);
        case 'syncEnabled': return is_bool($v);
        case 'syncFrequency': return $v === 'daily' || $v === 'hourly';
        case 'syncStart': case 'syncEnd': return $v === '' || membership_valid_ymd($v);
        default: return membership_valid_mmdd($v);
    }
}

function membership_settings_read() {
    $defaults = membership_settings_defaults();
    $stored = membership_read_json(membership_settings_file(), []);
    $out = $defaults;
    foreach ($defaults as $k => $_) {
        if (isset($stored[$k]) && membership_setting_valid($k, $stored[$k])) $out[$k] = $stored[$k];
    }
    return $out;
}

// Merges validated changes into settings.json under a lock. Returns the new settings or false.
function membership_settings_update($changes) {
    $file = membership_settings_file();
    return membership_with_lock($file, function () use ($file, $changes) {
        $cur = membership_settings_read();
        foreach (array_keys(membership_settings_defaults()) as $k) {
            if (isset($changes[$k])) $cur[$k] = $changes[$k];
        }
        $cur['updatedAt'] = gmdate('c');
        return membership_write_json($file, $cur) ? membership_settings_read() : false;
    });
}


// ---- Import commit shared by the browser importer (members-import.php) and the daily sync
// (members-sync.php). Re-validates every record, applies the import, and writes the roster,
// a dated snapshot (full imports that changed something), rejected rows and the batch log.
// $opts: minRosterFraction (refuse a FULL import smaller than that share of the current roster —
// protects against a truncated export), skipIfUnchanged (an identical roster writes nothing).
// Returns ['status' => HTTP code, 'payload' => array].
function membership_import_commit($rawMembers, $rawRejected, $mode, $sourceFile, $source, $opts = []) {
    if (!is_array($rawMembers)) return ['status' => 400, 'payload' => ['ok' => false, 'error' => 'Malformed import.']];
    if (count($rawMembers) > MEMBERSHIP_MAX_MEMBERS) return ['status' => 413, 'payload' => ['ok' => false, 'error' => 'Too many rows for a membership export.']];
    $mode = $mode === 'partial' ? 'partial' : 'full';
    $incoming = [];
    $rejected = [];
    $seenKeys = [];
    foreach ($rawMembers as $i => $m) {
        $v = membership_validate_member($m);
        if (is_string($v)) { $rejected[] = ['rowNumber' => $i + 2, 'reason' => $v, 'values' => '']; continue; }
        if (isset($seenKeys[$v['key']])) { $rejected[] = ['rowNumber' => $i + 2, 'reason' => 'Duplicate record key.', 'values' => '']; continue; }
        $seenKeys[$v['key']] = true;
        $incoming[] = $v;
    }
    // Rows the sender rejected (kept so they can be downloaded later).
    foreach ((is_array($rawRejected) ? array_slice($rawRejected, 0, 5000) : []) as $r) {
        $vals = is_array($r['row'] ?? null) ? implode(' | ', array_map('membership_clean_str', array_slice($r['row'], 0, 60))) : '';
        $rejected[] = ['rowNumber' => (int)($r['rowNumber'] ?? 0), 'reason' => membership_clean_str($r['reason'] ?? ''), 'values' => $vals];
    }
    if (!$incoming) return ['status' => 422, 'payload' => ['ok' => false, 'error' => 'No valid member rows to import.']];

    date_default_timezone_set('America/New_York');
    $sourceFile = basename(membership_clean_str($sourceFile !== '' ? $sourceFile : 'upload.csv'));
    $id = date('YmdHis');
    $guard = (float)($opts['minRosterFraction'] ?? 0);
    $skipUnchanged = !empty($opts['skipIfUnchanged']);

    $result = membership_with_lock(membership_members_file(), function () use ($incoming, $rejected, $mode, $sourceFile, $source, $id, $guard, $skipUnchanged) {
        $data = membership_read_json(membership_members_file(), []);
        $current = isset($data['members']) && is_array($data['members']) ? $data['members'] : [];
        if ($mode === 'full' && $guard > 0 && count($current) >= 20 && count($incoming) < $guard * count($current)) {
            return ['refused' => 'The export has ' . count($incoming) . ' members but the site has ' . count($current) . '; that looks incomplete, so nothing was changed.'];
        }
        $applied = membership_apply_import($current, $incoming, $mode);
        $changed = ($applied['added'] + $applied['updated'] + $applied['notInFile']) > 0;
        if ($skipUnchanged && !$changed) return $applied + ['changed' => false, 'summary' => null];
        $now = gmdate('c');
        $saved = membership_write_json(membership_members_file(), [
            'importedAt' => $now,
            'sourceFile' => $sourceFile,
            'members' => $applied['roster'],
        ]);
        if (!$saved) return false;
        $summary = membership_snapshot_summary($applied['roster'], $id, $mode, $sourceFile, $applied, count($rejected));
        // Only a FULL file is a snapshot of the whole club; a partial file is logged as a batch
        // but never becomes a point on a history chart.
        if ($mode === 'full') membership_write_json(membership_data_dir('snapshots') . '/' . $id . '.json', $summary);
        if ($rejected) membership_write_json(membership_data_dir('batches') . '/' . $id . '-rejected.json', $rejected);
        membership_append_json_list(membership_import_log_file(), [
            'id' => $id, 'timestamp' => $now, 'mode' => $mode, 'sourceFile' => $sourceFile, 'source' => $source,
            'count' => count($incoming), 'added' => $applied['added'], 'updated' => $applied['updated'],
            'unchanged' => $applied['unchanged'], 'notInFile' => $applied['notInFile'], 'rejected' => count($rejected),
            'rosterSize' => count($applied['roster']),
        ]);
        return $applied + ['changed' => true, 'summary' => $summary];
    });

    if ($result === false) return ['status' => 500, 'payload' => ['ok' => false, 'error' => 'Could not save the member list — please try again.']];
    if (isset($result['refused'])) return ['status' => 409, 'payload' => ['ok' => false, 'error' => $result['refused']]];
    if (is_array($result['summary'] ?? null)) unset($result['summary']['keys']);
    return ['status' => 200, 'payload' => [
        'ok' => true, 'batch' => $result['changed'] ? $id : null, 'mode' => $mode, 'changed' => $result['changed'],
        'added' => $result['added'], 'updated' => $result['updated'], 'unchanged' => $result['unchanged'], 'notInFile' => $result['notInFile'],
        'rejected' => count($rejected), 'summary' => $result['summary'] ?? null,
    ]];
}

// ---- Daily sync: a one-time token (only its SHA-256 hash is stored in data/auth.json), a status
// file the sync updates after every run, and a throttle shared with the login throttle.
function membership_sync_status_file() {
    return membership_data_dir() . '/sync-status.json';
}

function membership_sync_status_write($ok, $message, $extra = []) {
    $file = membership_sync_status_file();
    return membership_with_lock($file, function () use ($file, $ok, $message, $extra) {
        $cur = membership_read_json($file, []);
        $now = gmdate('c');
        $cur['lastRunAt'] = $now;
        $cur['ok'] = (bool)$ok;
        $cur['message'] = mb_substr((string)$message, 0, 300);
        if ($ok) $cur['lastSuccessAt'] = $now;
        $trigger = (string)($cur['claimedTrigger'] ?? 'direct');
        unset($cur['requestedAt'], $cur['claimedAt'], $cur['claimedTrigger']); // a finished run satisfies a pending request
        membership_sync_log_add(['at' => $now, 'ok' => (bool)$ok, 'trigger' => $trigger, 'message' => mb_substr((string)$message, 0, 300),
            'rows' => $extra['rows'] ?? null, 'added' => $extra['added'] ?? null, 'updated' => $extra['updated'] ?? null]);
        foreach (['changed', 'rows', 'added', 'updated', 'notInFile', 'rejected'] as $k) {
            if (array_key_exists($k, $extra)) $cur[$k] = $extra[$k];
        }
        return membership_write_json($file, $cur);
    });
}

// Non-secret summary shown on the dashboard and in the Developer menu.
function membership_sync_public() {
    $s = membership_read_json(membership_sync_status_file(), []);
    $a = membership_auth_read();
    return [
        'tokenSet' => !empty($a['syncTokenHash']), 'tokenCreatedAt' => $a['syncTokenCreatedAt'] ?? null,
        'lastRunAt' => $s['lastRunAt'] ?? null, 'lastSuccessAt' => $s['lastSuccessAt'] ?? null, 'ok' => $s['ok'] ?? null,
        'message' => $s['message'] ?? '', 'changed' => $s['changed'] ?? null,
        'requestedAt' => $s['requestedAt'] ?? null, 'claimedAt' => $s['claimedAt'] ?? null,
        'schedule' => membership_sync_schedule(),
    ];
}

// "Sync now" and the daily time: the website cannot reach into the club's computer, so the button only records a request. A small task
// there asks members-sync.php every few minutes (status "poll"); the first poll after a request claims it and runs the
// normal export. A finished run (membership_sync_status_write) clears the request.
function membership_sync_request_set() {
    $file = membership_sync_status_file();
    return membership_with_lock($file, function () use ($file) {
        $cur = membership_read_json($file, []);
        unset($cur['claimedAt']);
        $cur['requestedAt'] = gmdate('c');
        return membership_write_json($file, $cur);
    });
}

// The poll task asks this every few minutes. Returns 'manual' (Sync now pressed) or 'scheduled' (today's sync time has
// passed and no run has finished since) once per run, else false. A claim older than 30 minutes is treated as lost.
function membership_sync_claim() {
    $file = membership_sync_status_file();
    return membership_with_lock($file, function () use ($file) {
        $cur = membership_read_json($file, []);
        $now = time();
        if (!empty($cur['claimedAt']) && $now - (int)strtotime($cur['claimedAt']) < 1800) return false;
        if (!empty($cur['claimedAt'])) { // the last claimed import never reported: log it and release the claim
            membership_sync_log_add(['at' => gmdate('c'), 'ok' => false, 'trigger' => (string)($cur['claimedTrigger'] ?? 'scheduled'), 'message' => 'The club computer started this import but never reported a result.', 'rows' => null, 'added' => null, 'updated' => null]);
            unset($cur['claimedAt'], $cur['claimedTrigger']);
            membership_write_json($file, $cur);
        }
        $trigger = false;
        if (!empty($cur['requestedAt'])) $trigger = 'manual';
        elseif (membership_sync_schedule_due($cur, $now)) $trigger = 'scheduled';
        if ($trigger === false) return false;
        $cur['claimedAt'] = gmdate('c');
        $cur['claimedTrigger'] = $trigger;
        return membership_write_json($file, $cur) ? $trigger : false;
    });
}

function membership_sync_schedule() {
    $s = membership_settings_read();
    return ['enabled' => $s['syncEnabled'], 'frequency' => $s['syncFrequency'], 'time' => $s['syncTime'], 'start' => $s['syncStart'], 'end' => $s['syncEnd']];
}

// Is a scheduled run due now? Needs the schedule enabled and today (Eastern) inside the optional start/end dates.
// Daily: today's time has passed and no run has finished since it. Hourly: none finished in the last hour.
function membership_sync_schedule_due($cur, $now) {
    $sc = membership_sync_schedule();
    if (!$sc['enabled']) return false;
    $today = (new DateTime('@' . $now))->setTimezone(new DateTimeZone('America/New_York'))->format('Y-m-d');
    if ($sc['start'] !== '' && $today < $sc['start']) return false;
    if ($sc['end'] !== '' && $today > $sc['end']) return false;
    $last = empty($cur['lastRunAt']) ? 0 : (int)strtotime($cur['lastRunAt']);
    if ($sc['frequency'] === 'hourly') return $now - $last >= 3600;
    $due = (new DateTime('today ' . $sc['time'], new DateTimeZone('America/New_York')))->getTimestamp();
    return $now >= $due && $last < $due;
}

// One row per sync run (newest first, last 200), shown in Developer -> Data Import.
function membership_sync_log_file() {
    return membership_data_dir() . '/sync-log.json';
}

function membership_sync_log_add($entry) {
    membership_job_result_queue('sync', !empty($entry['ok']), (string)($entry['trigger'] ?? ''), (string)($entry['message'] ?? ''));
    $file = membership_sync_log_file();
    return membership_with_lock($file, function () use ($file, $entry) {
        $log = membership_read_json($file, []);
        if (!is_array($log)) $log = [];
        array_unshift($log, $entry);
        return membership_write_json($file, array_slice($log, 0, 200));
    });
}

function membership_sync_log_read($n = 60) {
    $log = membership_read_json(membership_sync_log_file(), []);
    return is_array($log) ? array_slice($log, 0, $n) : [];
}

function membership_sync_token_ok($token) {
    $a = membership_auth_read();
    $h = (string)($a['syncTokenHash'] ?? '');
    return is_string($token) && strlen($token) >= 20 && $h !== '' && hash_equals($h, hash('sha256', $token));
}

// Creates a new token (replacing any old one) and returns it — the only time it is ever visible.
function membership_sync_token_new() {
    $token = 'mmsync_' . bin2hex(random_bytes(24));
    return membership_auth_update(['syncTokenHash' => hash('sha256', $token), 'syncTokenCreatedAt' => gmdate('c')]) ? $token : false;
}

function membership_sync_token_revoke() {
    return membership_auth_update(['syncTokenHash' => '', 'syncTokenCreatedAt' => null]);
}

// The developer password also opens the website (the owner's request), but only once it has been changed
// from the initial one: the initial password is a known default and must never unlock member data. A changed
// developer password is stored as devHash in data/auth.json; the initial one never is.
function membership_dev_password_login_ok($pw) {
    $a = membership_auth_read();
    $h = (string)($a['devHash'] ?? '');
    return $h !== '' && membership_verify_password($pw, $h);
}


// ---- Reeder Rewards: members who have opted in (tracked by member number, like permissions). When one of
// them signs in through their own access link or remembered-browser cookie (the only sign-ins that identify WHO
// signed in), an email built from an editable template is sent to Reeder Chevrolet. A password sign-in does not
// identify a member, so it never triggers it. Settings: data/reeder-settings.json; members: data/reeder-members.json.
const MEMBERSHIP_REEDER_MIN_GAP = 43200; // at most one email per member per 12 hours, however often they sign in

const MEMBERSHIP_REEDER_FIELDS = [
    'firstName' => 'First name', 'lastName' => 'Last name', 'fullName' => 'Full name', 'memberNumber' => 'Member number',
    'email' => 'Email', 'phone' => 'Phone', 'address' => 'Address', 'city' => 'City', 'state' => 'State', 'zip' => 'Zip',
    'membershipType' => 'Membership type', 'status' => 'Status', 'joinDate' => 'Join date', 'expirationDate' => 'Expiration date',
    'spouseFirstName' => 'Spouse first name', 'year' => 'Corvette year', 'model' => 'Corvette model', 'color' => 'Corvette color',
    'signedInAt' => 'Sign-in date and time',
];

function membership_reeder_members_file() { return membership_data_dir() . '/reeder-members.json'; }
function membership_reeder_settings_file() { return membership_data_dir() . '/reeder-settings.json'; }

function membership_reeder_settings() {
    $d = membership_read_json(membership_reeder_settings_file(), []);
    if (!is_array($d)) $d = [];
    // The summary email's subject. A saved subject left over from the old one-member-per-sign-in email is replaced.
    $subject = (string)($d['subject'] ?? '');
    if ($subject === '' || preg_match('/has\s+opted[- ]?in|signed\s+in/i', $subject)) $subject = 'Reeder Reward Program Monthly Updates';
    return [
        'toEmail' => (string)($d['toEmail'] ?? ''),
        // Automatic monthly send: day of the month (1-28), 0 = off. lastScheduledMonth is 'YYYY-MM' of the last run that was
        // completed; lastScheduledRun describes the latest attempt for the Admin screen.
        'scheduleDay' => (int)($d['scheduleDay'] ?? 0),
        'lastScheduledMonth' => (string)($d['lastScheduledMonth'] ?? ''),
        'lastScheduledRun' => is_array($d['lastScheduledRun'] ?? null) ? $d['lastScheduledRun'] : null,
        'subject' => $subject,
        'body' => (string)($d['body'] ?? "A Reeder Rewards member signed in to the ETCC Membership Manager.\n\n" .
            "Name: {{fullName}}\nMember #: {{memberNumber}}\nEmail: {{email}}\nPhone: {{phone}}\n" .
            "Address: {{address}}, {{city}}, {{state}} {{zip}}\nCorvette: {{year}} {{model}} ({{color}})\n" .
            "Membership: {{membershipType}}, {{status}}, expires {{expirationDate}}\n\nSigned in: {{signedInAt}}\n"),
    ];
}

// Returns '' on success or an error message. $scheduleDay = null keeps the saved day.
function membership_reeder_settings_save($toEmail, $subject, $body, $scheduleDay = null) {
    $toEmail = trim((string)$toEmail); $subject = trim((string)$subject); $body = (string)$body;
    if ($toEmail !== '' && !filter_var($toEmail, FILTER_VALIDATE_EMAIL)) return 'That is not a valid email address.';
    if ($subject === '' || strlen($subject) > 200) return 'Give the email a subject (up to 200 characters).';
    if (trim($body) === '' || strlen($body) > 5000) return 'The email body cannot be empty or longer than 5000 characters.';
    if ($scheduleDay !== null) {
        $scheduleDay = (int)$scheduleDay;
        if ($scheduleDay < 0 || $scheduleDay > 28) return 'Choose a day from 1 to 28, or none.';
    }
    $file = membership_reeder_settings_file();
    $ok = membership_with_lock($file, function () use ($file, $toEmail, $subject, $body, $scheduleDay) {
        $old = membership_reeder_settings();
        return membership_write_json($file, ['toEmail' => $toEmail, 'subject' => $subject, 'body' => $body, 'updatedAt' => gmdate('c'),
            'scheduleDay' => $scheduleDay === null ? $old['scheduleDay'] : $scheduleDay,
            'lastScheduledMonth' => $old['lastScheduledMonth'], 'lastScheduledRun' => $old['lastScheduledRun']]) ? true : false;
    });
    return $ok ? '' : 'Could not save the settings.';
}

function membership_reeder_rows() {
    $rows = membership_read_json(membership_reeder_members_file(), []);
    return is_array($rows) ? $rows : [];
}

// Enrolled members joined with the live roster (current name/email); members no longer on the roster are skipped.
function membership_reeder_list() {
    $byNumber = [];
    foreach (membership_roster() as $m) { if (!empty($m['memberNumber'])) $byNumber[(string)$m['memberNumber']] = $m; }
    $out = [];
    foreach (membership_reeder_rows() as $r) {
        $m = $byNumber[(string)$r['memberNumber']] ?? null;
        if (!$m) continue;
        $out[] = ['memberNumber' => $r['memberNumber'], 'name' => trim(($m['firstName'] ?? '') . ' ' . ($m['lastName'] ?? '')),
            'email' => $m['email'] ?? '', 'addedAt' => $r['addedAt'] ?? null, 'lastNotifiedAt' => $r['lastNotifiedAt'] ?? null,
            'optedOutAt' => $r['optedOutAt'] ?? null,
            // When the status last changed (opt-in, opt-out or opt back in). Older rows fall back to their latest date.
            'statusChangedAt' => $r['statusChangedAt'] ?? max($r['addedAt'] ?? '', $r['optedOutAt'] ?? '')];
    }
    return $out;
}

// Opts a member in (or back in), or opts them out. An opt-out keeps the entry (marked optedOutAt) so the Reeder Rewards
// tab still shows who left; opting back in clears it and restarts the opt-in date.
function membership_reeder_set($memberNumber, $enrolled) {
    $memberNumber = trim((string)$memberNumber);
    if ($memberNumber === '') return false;
    $file = membership_reeder_members_file();
    return membership_with_lock($file, function () use ($file, $memberNumber, $enrolled) {
        $rows = membership_reeder_rows();
        $idx = null;
        foreach ($rows as $i => $r) { if ((string)$r['memberNumber'] === $memberNumber) $idx = $i; }
        if ($enrolled) {
            if ($idx === null) {
                $rows[] = ['memberNumber' => $memberNumber, 'addedAt' => gmdate('c'), 'statusChangedAt' => gmdate('c')];
            } else {
                if (empty($rows[$idx]['optedOutAt'])) return true; // already in
                unset($rows[$idx]['optedOutAt']);
                $rows[$idx]['addedAt'] = gmdate('c');
                $rows[$idx]['statusChangedAt'] = gmdate('c');
            }
        } else {
            if ($idx === null || !empty($rows[$idx]['optedOutAt'])) return true; // nothing to do
            $rows[$idx]['optedOutAt'] = gmdate('c');
            $rows[$idx]['statusChangedAt'] = gmdate('c');
        }
        return membership_write_json($file, $rows) ? true : false;
    });
}

// Removes the member's entry completely (opt-in and opt-out history included).
function membership_reeder_delete($memberNumber) {
    $memberNumber = trim((string)$memberNumber);
    if ($memberNumber === '') return false;
    $file = membership_reeder_members_file();
    return membership_with_lock($file, function () use ($file, $memberNumber) {
        $rows = membership_reeder_rows();
        $kept = array_values(array_filter($rows, function ($r) use ($memberNumber) { return (string)$r['memberNumber'] !== $memberNumber; }));
        if (count($kept) === count($rows)) return false;
        return membership_write_json($file, $kept) ? true : false;
    });
}

function membership_reeder_is_enrolled($memberNumber) {
    $memberNumber = trim((string)$memberNumber);
    if ($memberNumber === '') return false;
    foreach (membership_reeder_rows() as $r) {
        if ((string)$r['memberNumber'] === $memberNumber) return empty($r['optedOutAt']);
    }
    return false;
}

// Fills {{field}} placeholders from one roster row. Unknown placeholders and missing values become empty text.
function membership_reeder_render($template, $member, $signedInAt) {
    $vals = [];
    foreach (MEMBERSHIP_REEDER_FIELDS as $k => $label) { $vals[$k] = (string)($member[$k] ?? ''); }
    $vals['fullName'] = trim(($member['firstName'] ?? '') . ' ' . ($member['lastName'] ?? ''));
    $vals['signedInAt'] = $signedInAt;
    return preg_replace_callback('/\{\{\s*([A-Za-z]+)\s*\}\}/', function ($m) use ($vals) { return $vals[$m[1]] ?? ''; }, (string)$template);
}

// The opted-in / opted-out lists for the Reeder email (the summary form of the message). In the template, put
// {{optedInMembers}} and {{optedOutMembers}} where each list should go; a template without them gets each list inserted
// right after its "opted-in" / "opted-out" line (appended at the end if there is no such line).
// A member belongs in the email when their status changed after Reeder was last told (or Reeder was never told).
function membership_reeder_pending($r) {
    if (empty($r['statusChangedAt'])) return false;
    if (empty($r['lastNotifiedAt'])) return true;
    return strtotime($r['statusChangedAt']) > strtotime($r['lastNotifiedAt']);
}

// One member's entry in the email: name, number, what happened and when, then address / email / phone when known.
function membership_reeder_line($name, $number, $what, $when, $m) {
    $line = '  - ' . $name . ' (#' . $number . ') - ' . $what . ' ' . membership_report_date($when);
    $addr = trim(trim((string)($m['address'] ?? '')) . ', ' . trim((string)($m['city'] ?? '')) . ', ' . trim(trim((string)($m['state'] ?? '')) . ' ' . trim((string)($m['zip'] ?? ''))), ' ,');
    if ($addr !== '') $line .= "\n      Address: " . $addr;
    if (trim((string)($m['email'] ?? '')) !== '') $line .= "\n      Email: " . trim((string)$m['email']);
    if (trim((string)($m['phone'] ?? '')) !== '') $line .= "\n      Phone: " . trim((string)$m['phone']);
    return $line;
}

// Members deleted from the program whose opt-out Reeder has not been told about yet. The details are copied at delete time
// (the entry itself is gone), and the record is cleared when the email to Reeder is sent.
function membership_reeder_removed_file() { return membership_data_dir() . '/reeder-removed.json'; }

function membership_reeder_removed_rows() {
    $rows = membership_read_json(membership_reeder_removed_file(), []);
    return is_array($rows) ? $rows : [];
}

function membership_reeder_queue_removed($memberNumber) {
    $memberNumber = trim((string)$memberNumber);
    $m = [];
    foreach (membership_roster() as $x) { if ((string)($x['memberNumber'] ?? '') === $memberNumber) { $m = $x; break; } }
    $entry = ['memberNumber' => $memberNumber, 'name' => trim(($m['firstName'] ?? '') . ' ' . ($m['lastName'] ?? '')), 'optedOutAt' => gmdate('c'),
        'address' => $m['address'] ?? '', 'city' => $m['city'] ?? '', 'state' => $m['state'] ?? '', 'zip' => $m['zip'] ?? '',
        'email' => $m['email'] ?? '', 'phone' => $m['phone'] ?? ''];
    foreach (membership_reeder_rows() as $r) {
        if ((string)$r['memberNumber'] === $memberNumber && !empty($r['optedOutAt'])) $entry['optedOutAt'] = $r['optedOutAt'];
    }
    $file = membership_reeder_removed_file();
    return membership_with_lock($file, function () use ($file, $entry) {
        $rows = array_values(array_filter(membership_reeder_removed_rows(), function ($r) use ($entry) { return (string)$r['memberNumber'] !== $entry['memberNumber']; }));
        $rows[] = $entry;
        return membership_write_json($file, $rows) ? true : false;
    });
}

function membership_reeder_lists() {
    $in = []; $out = [];
    $byNumber = [];
    foreach (membership_roster() as $m) { if (!empty($m['memberNumber'])) $byNumber[(string)$m['memberNumber']] = $m; }
    foreach (membership_reeder_list() as $r) {
        if (!membership_reeder_pending($r)) continue;
        $m = $byNumber[(string)$r['memberNumber']] ?? [];
        if (!empty($r['optedOutAt'])) $out[] = membership_reeder_line($r['name'], $r['memberNumber'], 'opted out', $r['optedOutAt'], $m);
        else $in[] = membership_reeder_line($r['name'], $r['memberNumber'], 'opted in', $r['addedAt'], $m);
    }
    foreach (membership_reeder_removed_rows() as $r) {
        $out[] = membership_reeder_line($r['name'] ?: ('Member #' . $r['memberNumber']), $r['memberNumber'], 'opted out (deleted from the program)', $r['optedOutAt'], $r);
    }
    return [$in, $out];
}

function membership_reeder_digest($set) {
    list($in, $out) = membership_reeder_lists();
    $inText = $in ? implode("\n", $in) : '  (none)';
    $outText = $out ? implode("\n", $out) : '  (none)';
    $body = (string)$set['body'];
    $hasIn = preg_match('/\{\{\s*optedInMembers\s*\}\}/', $body);
    $hasOut = preg_match('/\{\{\s*optedOutMembers\s*\}\}/', $body);
    $body = preg_replace_callback('/\{\{\s*optedInMembers\s*\}\}/', function () use ($inText) { return $inText; }, $body);
    $body = preg_replace_callback('/\{\{\s*optedOutMembers\s*\}\}/', function () use ($outText) { return $outText; }, $body);
    $lines = preg_split('/\r?\n/', $body);
    $res = []; $doneIn = $hasIn; $doneOut = $hasOut;
    foreach ($lines as $ln) {
        $res[] = $ln;
        if (!$doneOut && preg_match('/opted[- ]?out/i', $ln)) { $res[] = $outText; $doneOut = true; }
        elseif (!$doneIn && preg_match('/opted[- ]?in/i', $ln)) { $res[] = $inText; $doneIn = true; }
    }
    if (!$doneIn) { $res[] = ''; $res[] = 'Opted in:'; $res[] = $inText; }
    if (!$doneOut) { $res[] = ''; $res[] = 'Opted out:'; $res[] = $outText; }
    if (!$in && !$out) array_unshift($res, 'There were no opt-in or opt-out changes since the last update.', '');
    $names = [];
    foreach (membership_reeder_list() as $r) $names[] = $r['name'];
    $when = date('n/j/Y g:i A T');
    $subject = str_replace(["\r", "\n"], ' ', membership_reeder_render($set['subject'], ['firstName' => '', 'lastName' => ''], $when));
    $subject = str_replace('  ', ' ', $subject);
    return [$subject, implode("\n", $res)];
}

// Sends the Reeder email for one member. $to is the recipient (the saved Reeder address, or the developer mailbox for
// the test button). Returns true or an error string. Never throws: a failed email must never break a sign-in.
function membership_reeder_send($member, $to) {
    try {
        require_once __DIR__ . '/mailer.php';
        $set = membership_reeder_settings();
        $when = date('n/j/Y g:i A T');
        $subject = str_replace(["\r", "\n"], ' ', membership_reeder_render($set['subject'], $member, $when));
        $body = membership_reeder_render($set['body'], $member, $when);
        return membership_send_mail($to, $subject, $body);
    } catch (Throwable $e) {
        return 'Email failed.';
    }
}

// Sign-ins no longer email Reeder one member at a time: Reeder now gets the summary email (membership_reeder_send_pending)
// that the Admin "Send email to Reeder" button sends. Kept as a no-op because index.php still calls it after a sign-in.
function membership_reeder_notify($memberNumber) {
    return;
}

// Sends the summary email to the saved Reeder address and flags every member in it as reported (lastNotifiedAt), so they
// are not sent again. Returns the number of members reported, or an error string. Sends nothing when no change is waiting.
// $allowEmpty = true (the monthly job): send even when nothing changed, so Reeder is told there were no changes.
function membership_reeder_send_pending($allowEmpty = false) {
    try {
        require_once __DIR__ . '/mailer.php';
        $set = membership_reeder_settings();
        if ($set['toEmail'] === '') return 'Enter the Reeder email address and save it first.';
        $pending = [];
        foreach (membership_reeder_list() as $r) { if (membership_reeder_pending($r)) $pending[] = (string)$r['memberNumber']; }
        $removed = membership_reeder_removed_rows();
        if (!$pending && !$removed && !$allowEmpty) return 'No status changes are waiting to be reported to Reeder.';
        list($subject, $text) = membership_reeder_digest($set);
        $sent = membership_send_mail($set['toEmail'], $subject, $text);
        if ($sent !== true) return 'The email could not be sent.';
        $file = membership_reeder_members_file();
        membership_with_lock($file, function () use ($file, $pending) {
            $rows = membership_reeder_rows();
            foreach ($rows as &$r) { if (in_array((string)$r['memberNumber'], $pending, true)) $r['lastNotifiedAt'] = gmdate('c'); }
            unset($r);
            return membership_write_json($file, $rows) ? true : false;
        });
        if ($removed) {
            $rf = membership_reeder_removed_file();
            membership_with_lock($rf, function () use ($rf) { return membership_write_json($rf, []) ? true : false; });
        }
        return count($pending) + count($removed);
    } catch (Throwable $e) {
        return 'The email could not be sent.';
    }
}

// Queues a member for the next email to Reeder by stamping their status as changed now.
function membership_reeder_flag($memberNumber) {
    $memberNumber = trim((string)$memberNumber);
    $file = membership_reeder_members_file();
    return membership_with_lock($file, function () use ($file, $memberNumber) {
        $rows = membership_reeder_rows();
        $found = false;
        foreach ($rows as &$r) {
            if ((string)$r['memberNumber'] === $memberNumber) { $r['statusChangedAt'] = gmdate('c'); $found = true; }
        }
        unset($r);
        return $found ? (membership_write_json($file, $rows) ? true : false) : false;
    });
}


// ---- Access Control report: every member with ANY kind of access (approved for at least one permission), with
// their permissions and active self-issued sign-in links. Used by the Access Control tab and the emailed copy.
function membership_access_report() {
    $by = [];
    foreach (membership_permissions() as $key => $label) {
        foreach (membership_permission_list($key, true) as $r) {
            $n = (string)$r['memberNumber'];
            if (!isset($by[$n])) $by[$n] = ['memberNumber' => $n, 'name' => $r['name'], 'email' => $r['email'], 'permissions' => [], 'links' => 0, 'lastUsedAt' => null, 'status' => 'Revoked', 'revokedAt' => null, 'approvedAt' => null];
            $by[$n]['permissions'][] = $r['revoked'] ? $label . ' (revoked)' : $label;
            if (!$by[$n]['approvedAt'] || ($r['addedAt'] ?? '') < $by[$n]['approvedAt']) $by[$n]['approvedAt'] = $r['addedAt'] ?? null; // earliest approval
            if (!$r['revoked']) $by[$n]['status'] = 'Active';
            elseif (!empty($r['revokedAt']) && (!$by[$n]['revokedAt'] || $r['revokedAt'] > $by[$n]['revokedAt'])) $by[$n]['revokedAt'] = $r['revokedAt'];
        }
    }
    foreach (membership_access_read() as $l) {
        $n = (string)($l['memberNumber'] ?? '');
        if ($n === '' || !isset($by[$n]) || !empty($l['revoked'])) continue;
        $by[$n]['links']++;
        $used = $l['lastUsedAt'] ?? null;
        if ($used && (!$by[$n]['lastUsedAt'] || $used > $by[$n]['lastUsedAt'])) $by[$n]['lastUsedAt'] = $used;
    }
    $rows = array_values($by);
    usort($rows, function ($a, $b) { return strcasecmp($a['name'], $b['name']); });
    return $rows;
}

function membership_report_date($iso) {
    if (!$iso) return '';
    try { return (new DateTime($iso))->setTimezone(new DateTimeZone('America/New_York'))->format('n/j/Y g:i A'); } catch (Throwable $e) { return ''; }
}

// Plain-text copy of a list, for email. $which: 'access' or 'reeder'. Returns [subject, body].
function membership_report_text($which) {
    if ($which === 'notloggedin') {
        $d = membership_nli_read();
        $rows = $d['rows'] ?? [];
        $lines = ['Members who have not logged in to the club website (' . count($rows) . ')' . (!empty($d['importedAt']) ? ', from ClubExpress ' . membership_report_date($d['importedAt']) : ''), ''];
        foreach ($rows as $r) $lines[] = $r['name'] . ' | ' . $r['email'] . ' | ' . $r['phone'] . ' | joined ' . $r['joinDate'] . ' | expires ' . $r['expDate'];
        if (!$rows) $lines[] = 'No list has been imported yet.';
        return ['ETCC Membership Manager - members who have not logged in', implode("\n", $lines) . "\n"];
    }
    if ($which === 'reeder') {
        $rows = membership_reeder_list();
        $lines = ['Reeder Rewards members (' . count($rows) . ', including opted out)', ''];
        foreach ($rows as $r) $lines[] = $r['name'] . ' | #' . $r['memberNumber'] . ' | ' . $r['email'] . ' | opted in ' . membership_report_date($r['addedAt']) . ($r['optedOutAt'] ? ' | OPTED OUT ' . membership_report_date($r['optedOutAt']) : '');
        if (!$rows) $lines[] = 'Nobody has opted in yet.';
        return ['ETCC Membership Manager — Reeder Rewards members', implode("\n", $lines) . "\n"];
    }
    $rows = membership_access_report();
    $lines = ['Members with access (' . count($rows) . ', including revoked)', ''];
    foreach ($rows as $r) {
        $lines[] = $r['name'] . ' | #' . $r['memberNumber'] . ' | ' . $r['email'] . ' | ' . $r['status'] . ' | ' . implode(', ', $r['permissions']) . ' | approved ' . membership_report_date($r['approvedAt']) .
            ' | active links: ' . $r['links'] . ($r['lastUsedAt'] ? ' | last sign-in ' . membership_report_date($r['lastUsedAt']) : '') . ($r['revokedAt'] ? ' | link revoked ' . membership_report_date($r['revokedAt']) : '');
    }
    if (!$rows) $lines[] = 'Nobody has been approved for any permission yet.';
    return ['ETCC Membership Manager — Access Control list', implode("\n", $lines) . "\n"];
}


// ---- Email log (Admin -> Email log): every email the site sends or fails to send, newest last in the file, capped at
// the most recent 500. The stored copy of the message has its secret links hidden: a sign-in link (?access=...) or a
// password-reset link (?token=...) is replaced by [hidden], because those links ARE the credential and the log must
// never become a place where one can be lifted. Written from membership_send_mail (mailer.php).
const MEMBERSHIP_EMAIL_LOG_MAX = 500;

function membership_email_log_file() { return membership_data_dir() . '/email-log.json'; }

function membership_email_log_redact($text) {
    return preg_replace('/([?&](?:access|token)=)[A-Za-z0-9_\-]+/', '$1[hidden]', (string)$text);
}

function membership_email_log_add($to, $cc, $bcc, $subject, $body, $result) {
    try {
        $file = membership_email_log_file();
        $entry = ['id' => bin2hex(random_bytes(6)), 'at' => gmdate('c'), 'to' => (string)$to, 'cc' => (string)$cc, 'bcc' => (string)$bcc,
            'subject' => (string)$subject, 'body' => membership_email_log_redact($body), 'ok' => $result === true,
            'error' => $result === true ? '' : substr((string)$result, 0, 300)];
        $GLOBALS['reeder_last_email_id'] = $entry['id']; // lets a caller link to the entry it just caused (Reeder run history)
        membership_with_lock($file, function () use ($file, $entry) {
            $rows = membership_read_json($file, []);
            if (!is_array($rows)) $rows = [];
            $rows[] = $entry;
            if (count($rows) > MEMBERSHIP_EMAIL_LOG_MAX) $rows = array_slice($rows, -MEMBERSHIP_EMAIL_LOG_MAX);
            return membership_write_json($file, $rows) ? true : false;
        });
    } catch (Throwable $e) { /* logging must never stop an email */ }
}

// Newest first, without the message bodies (fetch one with membership_email_log_get).
function membership_email_log_list() {
    $rows = membership_read_json(membership_email_log_file(), []);
    if (!is_array($rows)) return [];
    $out = [];
    foreach (array_reverse($rows) as $r) {
        $out[] = ['id' => $r['id'] ?? '', 'at' => $r['at'] ?? null, 'to' => $r['to'] ?? '', 'cc' => $r['cc'] ?? '', 'bcc' => $r['bcc'] ?? '',
            'subject' => $r['subject'] ?? '', 'ok' => !empty($r['ok']), 'error' => $r['error'] ?? ''];
    }
    return $out;
}

function membership_email_log_get($id) {
    foreach (membership_read_json(membership_email_log_file(), []) as $r) { if (($r['id'] ?? '') === $id) return $r; }
    return null;
}

function membership_email_log_delete($id) {
    $file = membership_email_log_file();
    return membership_with_lock($file, function () use ($file, $id) {
        $rows = membership_read_json($file, []);
        if (!is_array($rows)) return false;
        $kept = array_values(array_filter($rows, function ($r) use ($id) { return ($r['id'] ?? '') !== $id; }));
        if (count($kept) === count($rows)) return false;
        return membership_write_json($file, $kept) ? true : false;
    });
}

// Run history for the automatic monthly email (Admin -> Reeder Rewards). Every run of the cron job is recorded, including
// days when nothing was due; a run triggered by a site visit is recorded only when it actually tried to send. Newest last
// in the file, capped at 200.
function membership_reeder_history_file() { return membership_data_dir() . '/reeder-run-history.json'; }

function membership_reeder_history_add($source, $status, $sent, $note, $emailId = '') {
    // Daily "not due" checks are not results; only an attempt is reported.
    if (in_array($status, ['sent', 'nothing', 'failed'], true)) membership_job_result_queue('reeder', $status !== 'failed', (string)$source, (string)$note);
    try {
        $file = membership_reeder_history_file();
        $entry = ['at' => gmdate('c'), 'source' => $source, 'status' => $status, 'sent' => (int)$sent, 'note' => (string)$note, 'emailId' => (string)$emailId];
        membership_with_lock($file, function () use ($file, $entry) {
            $rows = membership_read_json($file, []);
            if (!is_array($rows)) $rows = [];
            $rows[] = $entry;
            if (count($rows) > 200) $rows = array_slice($rows, -200);
            return membership_write_json($file, $rows) ? true : false;
        });
    } catch (Throwable $e) { /* history must never stop a run */ }
}

function membership_reeder_history_list($limit = 60) {
    $rows = membership_read_json(membership_reeder_history_file(), []);
    return is_array($rows) ? array_slice(array_reverse($rows), 0, $limit) : [];
}

// Saves just the automatic-send day (0 = off) and re-arms the schedule: if the month was marked finished by a run that did
// not actually email Reeder (older runs, or a day that has since changed), that mark is cleared so the email still goes out
// on the new day this month. A day still ahead this month always runs on that date, even if an email already went out
// this month; a day that has already passed is left alone once an email went out, so saving never causes a second one.
// Returns '' or an error message.
function membership_reeder_schedule_save($day) {
    $day = (int)$day;
    if ($day < 0 || $day > 28) return 'Choose a day from 1 to 28, or leave it blank for off.';
    $file = membership_reeder_settings_file();
    $ok = membership_with_lock($file, function () use ($file, $day) {
        $d = membership_read_json($file, []);
        if (!is_array($d)) $d = [];
        $d['scheduleDay'] = $day;
        $last = $d['lastScheduledRun'] ?? null;
        // A day still ahead this month always runs on that date, even if an email already went out this month.
        $todayDay = (int)(new DateTime('now', new DateTimeZone('America/New_York')))->format('j');
        if ($day > $todayDay || empty($last['emailed'])) { $d['lastScheduledMonth'] = ''; $d['lastScheduledRun'] = null; }
        return membership_write_json($file, $d) ? true : false;
    });
    return $ok ? '' : 'Could not save the schedule.';
}

// Automatic monthly email to Reeder. Run by the hosting cron job (reeder-cron.php, $source 'cron') and, as a fallback, after
// site visits ($source 'visit'). It is due once the chosen day of the month (club time, America/New_York) has arrived and
// nothing has been sent yet this month. A month is only marked done when the send worked or nothing was waiting; a failed
// send is retried at most once an hour. Returns [status, sent, note].
function membership_reeder_run_schedule($source = 'visit') {
    $res = ['off', 0, 'Automatic sending is off'];
    $GLOBALS['reeder_last_email_id'] = '';
    try {
        $set = membership_reeder_settings();
        if ($set['scheduleDay'] < 1) $res = ['off', 0, 'Automatic sending is off'];
        elseif ($set['toEmail'] === '') $res = ['off', 0, 'No Reeder email address is saved'];
        else {
            $now = new DateTime('now', new DateTimeZone('America/New_York'));
            $month = $now->format('Y-m');
            $last = $set['lastScheduledRun'];
            $retryWait = $last && !empty($last['error']) && !empty($last['at']) && time() - strtotime($last['at']) < 3600;
            if ((int)$now->format('j') < $set['scheduleDay']) $res = ['not_due', 0, 'Not due yet (scheduled for day ' . $set['scheduleDay'] . ')'];
            elseif ($set['lastScheduledMonth'] === $month) $res = ['already_done', 0, 'Already sent this month'];
            elseif ($retryWait) $res = ['retry_wait', 0, 'Waiting an hour after a failed send'];
            else {
                $file = membership_reeder_settings_file();
                // Claim the attempt under the lock so two runs cannot both send.
                $claimed = membership_with_lock($file, function () use ($file, $month) {
                    $cur = membership_reeder_settings();
                    if ($cur['lastScheduledMonth'] === $month) return false;
                    $l = $cur['lastScheduledRun'];
                    if ($l && !empty($l['error']) && !empty($l['at']) && time() - strtotime($l['at']) < 3600) return false;
                    $d = membership_read_json($file, []);
                    $d['lastScheduledRun'] = ['at' => gmdate('c'), 'sent' => 0, 'error' => 'running'];
                    return membership_write_json($file, $d) ? true : false;
                });
                if (!$claimed) $res = ['already_done', 0, 'Another run just handled it'];
                else {
                    $r = membership_reeder_send_pending(true);
                    $nothing = $r === 'No status changes are waiting to be reported to Reeder.';
                    $done = is_int($r) || $nothing;
                    membership_with_lock($file, function () use ($file, $r, $done, $month) {
                        $d = membership_read_json($file, []);
                        $d['lastScheduledRun'] = ['at' => gmdate('c'), 'sent' => is_int($r) ? $r : 0, 'emailed' => is_int($r), 'error' => $done ? '' : (string)$r];
                        if ($done) $d['lastScheduledMonth'] = $month;
                        return membership_write_json($file, $d) ? true : false;
                    });
                    $res = is_int($r) ? ['sent', $r, $r === 0 ? 'Email sent to Reeder: no changes this month' : 'Email sent to Reeder']
                        : ($nothing ? ['nothing', 0, 'Nothing to report, no email sent'] : ['failed', 0, (string)$r]);
                }
            }
        }
    } catch (Throwable $e) { $res = ['failed', 0, 'Unexpected error']; }
    // A cron run is always recorded; a visit only when it actually attempted something.
    if ($source === 'cron' || in_array($res[0], ['sent', 'nothing', 'failed'], true)) membership_reeder_history_add($source, $res[0], $res[1], $res[2], (string)($GLOBALS['reeder_last_email_id'] ?? ''));
    return $res;
}

// ---- "Members who have not logged in" (ClubExpress report 73, sent by the daily sync; shown on the Not Logged In tab).
// Stored as {importedAt, sourceFile, rows:[{name, location, email, phone, joinDate, expDate, lastRenewal}], error?, errorAt?}.
// The report has no member number; the page matches rows to the roster by email.
function membership_nli_file() { return membership_data_dir() . '/not-logged-in.json'; }

function membership_nli_read() {
    $d = membership_read_json(membership_nli_file(), []);
    return is_array($d) ? $d : [];
}

// Replaces the list with a fresh export. Returns '' or an error message.
function membership_nli_save($rows, $sourceFile) {
    if (!is_array($rows)) return 'No rows were sent.';
    if (count($rows) > 20000) return 'That list is too large.';
    $clean = [];
    foreach ($rows as $r) {
        if (!is_array($r)) continue;
        $row = [];
        foreach (['name', 'location', 'email', 'phone', 'joinDate', 'expDate', 'lastRenewal'] as $k) $row[$k] = substr(membership_clean_str($r[$k] ?? ''), 0, 200);
        if ($row['name'] === '' && $row['email'] === '') continue;
        $clean[] = $row;
    }
    $file = membership_nli_file();
    $ok = membership_with_lock($file, function () use ($file, $clean, $sourceFile) {
        return membership_write_json($file, ['importedAt' => gmdate('c'), 'sourceFile' => substr(membership_clean_str($sourceFile), 0, 120), 'rows' => $clean]) ? true : false;
    });
    return $ok ? '' : 'Could not save the list.';
}

// Records that the last export failed, keeping the previous list.
function membership_nli_fail($error) {
    membership_job_result_queue('sync', false, 'with the data import', (string)$error);
    $file = membership_nli_file();
    membership_with_lock($file, function () use ($file, $error) {
        $d = membership_nli_read();
        $d['error'] = substr(membership_clean_str($error), 0, 250);
        $d['errorAt'] = gmdate('c');
        return membership_write_json($file, $d) ? true : false;
    });
}

// ---- Dashboard email: a screenshot of the Dashboard, emailed to a list every few days (Admin -> Dashboard email). The
// website cannot run a browser, so the club's computer does the picture: its small sync task already asks members-sync.php
// every few minutes (status "poll"). When an email is due the poll answer carries a short-lived render token; that computer
// opens the Dashboard with it (index.php ?render=TOKEN) in Chrome, takes the screenshot and posts it back (status
// "dashboard"), and membership_dashmail_deliver() emails it. State lives in data/dashboard-email.json.
// Two such emails exist, told apart by $kind: 'dashboard' (a picture of the Dashboard) and 'membership' (a picture of the
// Monthly Meeting tab for last month). Each has its own settings file, schedule and history.
const MEMBERSHIP_DASHMAIL_SIGNATURE = "Alvin Crown\nETCC Membership Coordinator\nEmail: etccwebsite.membership@gmail.com\nWebsite: https://www.etccwebsite.com/";
const MEMBERSHIP_DASHMAIL_TOKEN_TTL = 900; // the render link works for 15 minutes

function membership_dashmail_kind($k) { return $k === 'membership' ? 'membership' : 'dashboard'; }
function membership_dashmail_file($kind = 'dashboard') { return membership_data_dir() . '/' . membership_dashmail_kind($kind) . '-email.json'; }

// A real calendar date as YYYY-MM-DD (the optional start and end of the automatic emails).
function membership_dashmail_date_ok($s) {
    return is_string($s) && preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $s, $m) && checkdate((int)$m[2], (int)$m[3], (int)$m[1]);
}

function membership_dashmail_read($kind = 'dashboard') {
    $m = membership_dashmail_kind($kind) === 'membership';
    $d = membership_read_json(membership_dashmail_file($kind), []);
    if (!is_array($d)) $d = [];
    $every = (int)($d['everyDays'] ?? 3);
    $time = (string)($d['time'] ?? '07:00');
    return [
        'enabled' => !empty($d['enabled']),
        'everyDays' => ($every >= 1 && $every <= 30) ? $every : 3,
        // The Membership email is scheduled around the meeting instead: this many days before each one.
        'kind' => membership_dashmail_kind($kind),
        'daysBefore' => (isset($d['daysBefore']) && (int)$d['daysBefore'] >= 0 && (int)$d['daysBefore'] <= 27) ? (int)$d['daysBefore'] : 3,
        'scheduleSince' => (int)($d['scheduleSince'] ?? 0),
        'sentForMeeting' => (string)($d['sentForMeeting'] ?? ''),
        'time' => preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $time) ? $time : '07:00',
        'startDate' => !$m && membership_dashmail_date_ok($d['startDate'] ?? '') ? (string)$d['startDate'] : '',
        'endDate' => !$m && membership_dashmail_date_ok($d['endDate'] ?? '') ? (string)$d['endDate'] : '',
        'recipients' => (string)($d['recipients'] ?? ''),
        'subject' => (string)($d['subject'] ?? ($m ? 'Membership' : 'Renewals')),
        'intro' => (string)($d['intro'] ?? ($m ? 'Below is a summary of the membership changes for the previous month.' : 'Below is the current Renewals status from the Membership Manager. Note that we are up to {{percent}} of members.')),
        'signature' => (string)($d['signature'] ?? MEMBERSHIP_DASHMAIL_SIGNATURE),
        'lastSentAt' => $d['lastSentAt'] ?? null,
        'requestedAt' => $d['requestedAt'] ?? null,
        'requestedTest' => !empty($d['requestedTest']),
        'claimedAt' => $d['claimedAt'] ?? null,
        'claimedTrigger' => $d['claimedTrigger'] ?? null,
        'lastPollAt' => $d['lastPollAt'] ?? null,
        'tokenHash' => (string)($d['tokenHash'] ?? ''),
        'tokenExpires' => (int)($d['tokenExpires'] ?? 0),
        'lastRun' => is_array($d['lastRun'] ?? null) ? $d['lastRun'] : null,
        'purgeDays' => max(0, min(3650, (int)($d['purgeDays'] ?? 0))), // recent runs older than this many days are dropped (0 = keep all)
        'history' => membership_history_purge(is_array($d['history'] ?? null) ? $d['history'] : [], (int)($d['purgeDays'] ?? 0)),
    ];
}

// Read-modify-write under the file's lock. $fn gets the raw array and returns the array to save, or false to save nothing.
function membership_dashmail_update($fn, $kind = 'dashboard') {
    $file = membership_dashmail_file($kind);
    return membership_with_lock($file, function () use ($file, $fn) {
        $d = membership_read_json($file, []);
        if (!is_array($d)) $d = [];
        $out = $fn($d);
        if ($out === false) return false;
        return membership_write_json($file, $out) ? true : false;
    });
}

// The valid, distinct addresses in a box where they were typed one per line (commas, semicolons and spaces also work).
function membership_dashmail_recipient_list($s) {
    $out = []; $seen = [];
    foreach (preg_split('/[\s,;]+/', (string)$s, -1, PREG_SPLIT_NO_EMPTY) as $e) {
        if (!filter_var($e, FILTER_VALIDATE_EMAIL) || isset($seen[strtolower($e)])) continue;
        $seen[strtolower($e)] = true;
        $out[] = $e;
    }
    return array_slice($out, 0, 25);
}

// Returns '' or an error message.
function membership_dashmail_save($enabled, $everyDays, $time, $recipients, $subject, $intro, $startDate = '', $endDate = '', $kind = 'dashboard', $daysBefore = 3, $signature = null) {
    if ($signature !== null) $signature = trim(str_replace("\r", '', (string)$signature));
    if ($signature !== null && strlen($signature) > 1000) return 'The signature is too long (up to 1000 characters).';
    $meeting = membership_dashmail_kind($kind) === 'membership';
    if ($meeting && (!is_numeric($daysBefore) || (int)$daysBefore < 0 || (int)$daysBefore > 27)) return 'Choose how many days before the meeting to send: 0 (meeting day) to 27.';
    $daysBefore = (int)$daysBefore;
    if ($meeting) $everyDays = 3; // not used for this email
    $everyDays = (int)$everyDays; $time = trim((string)$time); $subject = trim((string)$subject); $intro = trim((string)$intro);
    $startDate = trim((string)$startDate); $endDate = trim((string)$endDate);
    if ($startDate !== '' && !membership_dashmail_date_ok($startDate)) return 'Choose a valid start date, or leave it blank.';
    if ($endDate !== '' && !membership_dashmail_date_ok($endDate)) return 'Choose a valid end date, or leave it blank to keep sending.';
    if ($startDate !== '' && $endDate !== '' && $endDate < $startDate) return 'The end date must be on or after the start date.';
    if ($everyDays < 1 || $everyDays > 30) return 'Choose how often to send: every 1 to 30 days.';
    if (!preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $time)) return 'Choose a valid time of day.';
    if ($subject === '' || strlen($subject) > 200) return 'Give the email a subject (up to 200 characters).';
    if (strlen($intro) > 2000) return 'The intro message is too long (up to 2000 characters).';
    $bad = [];
    foreach (preg_split('/[\s,;]+/', (string)$recipients, -1, PREG_SPLIT_NO_EMPTY) as $e) { if (!filter_var($e, FILTER_VALIDATE_EMAIL)) $bad[] = $e; }
    if ($bad) return 'These are not valid email addresses: ' . implode(', ', array_slice($bad, 0, 5)) . '.';
    $list = membership_dashmail_recipient_list($recipients);
    if ($enabled && !$list) return 'Add at least one recipient before turning the automatic email on.';
    $ok = membership_dashmail_update(function ($d) use ($enabled, $everyDays, $time, $list, $subject, $intro, $startDate, $endDate, $meeting, $daysBefore, $signature) {
        if ($signature !== null) $d['signature'] = $signature;
        if ($meeting) {
            // Turning it on, or changing when it goes out, never sends for a send time that has already gone by.
            if (empty($d['scheduleSince']) || ($enabled && empty($d['enabled'])) || ($d['daysBefore'] ?? null) !== $daysBefore || ($d['time'] ?? null) !== $time) $d['scheduleSince'] = time();
            $d['daysBefore'] = $daysBefore;
        }
        $d['enabled'] = (bool)$enabled; $d['everyDays'] = $everyDays; $d['time'] = $time;
        $d['startDate'] = $startDate; $d['endDate'] = $endDate;
        $d['recipients'] = implode("\n", $list); $d['subject'] = $subject; $d['intro'] = $intro;
        return $d;
    }, $kind);
    return $ok ? '' : 'Could not save. Nothing was changed.';
}

// The Membership email's next send: ['meeting' => 'YYYY-MM-DD', 'ts' => unix time] for the first meeting (the first Tuesday
// of a month, as on the Monthly Meeting tab) that is today or later, has not had its email, and whose send time
// (daysBefore days earlier, Eastern) is allowed. A send missed while the club computer was off still goes out up to the
// meeting day. null when there is none (past the end date).
function membership_dashmail_meeting_next($set, $now) {
    $tz = new DateTimeZone('America/New_York');
    $today = (new DateTime('@' . (int)$now))->setTimezone($tz)->format('Y-m-d');
    $month = new DateTime(substr($today, 0, 7) . '-01 12:00', $tz);
    $parts = explode(':', $set['time']);
    for ($i = 0; $i < 36; $i++, $month->modify('+1 month')) {
        $meeting = new DateTime('first tuesday of ' . $month->format('F Y'), $tz);
        $date = $meeting->format('Y-m-d');
        if ($date < $today || $date === $set['sentForMeeting']) continue;
        $send = clone $meeting;
        $send->modify('-' . (int)$set['daysBefore'] . ' days');
        $send->setTime((int)$parts[0], (int)$parts[1], 0);
        $day = $send->format('Y-m-d');
        if ($set['startDate'] !== '' && $day < $set['startDate']) continue;
        if ($set['endDate'] !== '' && $day > $set['endDate']) return null;
        if ($send->getTimestamp() < $set['scheduleSince']) continue;
        return ['meeting' => $date, 'ts' => $send->getTimestamp()];
    }
    return null;
}

// When the next automatic email is due (unix time): $everyDays after the day of the last one, at the chosen time (Eastern).
// Never sent yet: today at that time.
function membership_dashmail_next_due($set, $now = null) {
    if ($set['kind'] === 'membership') {
        $n = membership_dashmail_meeting_next($set, $now === null ? time() : $now);
        return $n ? $n['ts'] : null;
    }
    $tz = new DateTimeZone('America/New_York');
    $parts = explode(':', $set['time']);
    if (empty($set['lastSentAt'])) {
        $d = new DateTime('now', $tz);
    } else {
        $d = new DateTime('@' . (int)strtotime($set['lastSentAt']));
        $d->setTimezone($tz);
        $d->modify('+' . (int)$set['everyDays'] . ' days');
    }
    $d->setTime((int)$parts[0], (int)$parts[1], 0);
    $ts = $d->getTimestamp();
    if ($set['startDate'] !== '') { // nothing goes out before the start date
        $s = new DateTime($set['startDate'] . ' ' . $set['time'], $tz);
        if ($ts < $s->getTimestamp()) $ts = $s->getTimestamp();
    }
    return $ts;
}

// Is the automatic sending finished: today (Eastern) is after the end date?
function membership_dashmail_ended($set, $now) {
    if ($set['endDate'] === '') return false;
    return (new DateTime('@' . (int)$now))->setTimezone(new DateTimeZone('America/New_York'))->format('Y-m-d') > $set['endDate'];
}

function membership_dashmail_due($set, $now) {
    if (!$set['enabled'] || !membership_dashmail_recipient_list($set['recipients']) || membership_dashmail_ended($set, $now)) return false;
    $lr = $set['lastRun'];
    // A failed attempt is retried at most once an hour.
    if ($lr && empty($lr['ok']) && ($lr['trigger'] ?? '') !== 'test' && !empty($lr['at']) && $now - (int)strtotime($lr['at']) < 3600) return false;
    $next = membership_dashmail_next_due($set, $now);
    return $next !== null && $now >= $next;
}

// "Send now" / "Send test to me": the website cannot reach the club computer, so this only records a request; the next poll
// (every few minutes) claims it.
function membership_dashmail_request($test, $kind = 'dashboard') {
    return membership_dashmail_update(function ($d) use ($test) {
        unset($d['claimedAt'], $d['claimedTrigger']);
        $d['requestedAt'] = gmdate('c');
        $d['requestedTest'] = (bool)$test;
        return $d;
    }, $kind);
}

// Asked by every poll. Notes that the club computer checked in, and when an email is due (requested, or its schedule is up)
// hands back ['trigger' => 'manual'|'test'|'scheduled', 'renderToken' => ...] once; a claim older than 30 minutes counts as lost.
function membership_dashmail_claim($kind = 'dashboard') {
    $result = false;
    membership_dashmail_update(function ($d) use (&$result, $kind) {
        $set = membership_dashmail_read($kind);
        $now = time();
        $d['lastPollAt'] = gmdate('c', $now);
        if (!empty($set['claimedAt']) && $now - (int)strtotime($set['claimedAt']) < 1800) return $d;
        if (!empty($set['claimedAt'])) { membership_lost_run($d, $kind === 'membership' ? 'membership' : 'dashboard'); $set['lastRun'] = $d['lastRun']; }
        $trigger = false;
        if (!empty($set['requestedAt'])) $trigger = $set['requestedTest'] ? 'test' : 'manual';
        elseif (membership_dashmail_due($set, $now)) $trigger = 'scheduled';
        if ($trigger === false) return $d;
        $token = 'mmdash_' . bin2hex(random_bytes(20));
        $d['claimedAt'] = gmdate('c', $now);
        $d['claimedTrigger'] = $trigger;
        unset($d['claimedMeeting']);
        if ($trigger === 'scheduled' && $set['kind'] === 'membership') { $n = membership_dashmail_meeting_next($set, $now); if ($n) $d['claimedMeeting'] = $n['meeting']; }
        $d['tokenHash'] = hash('sha256', $token);
        $d['tokenExpires'] = $now + MEMBERSHIP_DASHMAIL_TOKEN_TTL;
        $result = ['trigger' => $trigger, 'renderToken' => $token];
        return $d;
    }, $kind);
    return $result;
}

// Is this the render token of a claimed, unfinished, unexpired Dashboard email? (Only its hash is stored.)
function membership_dashmail_render_ok($token) {
    if (!is_string($token) || strlen($token) < 20) return false;
    foreach (['dashboard', 'membership'] as $kind) {
        $set = membership_dashmail_read($kind);
        if ($set['tokenHash'] !== '' && $set['tokenExpires'] > time() && hash_equals($set['tokenHash'], hash('sha256', $token))) return true;
    }
    return false;
}

// Records how the claimed run ended and clears the claim, the request and the render token. A real send (not a test) that
// worked starts the next period.
function membership_dashmail_finish($ok, $message, $count = 0, $kind = 'dashboard') {
    $GLOBALS['job_mail_kind'] = $kind === 'membership' ? 'membership' : 'dashboard';
    return membership_dashmail_update(function ($d) use ($ok, $message, $count) {
        $trigger = (string)($d['claimedTrigger'] ?? 'direct');
        $entry = ['at' => gmdate('c'), 'ok' => (bool)$ok, 'trigger' => $trigger, 'sent' => (int)$count, 'message' => mb_substr((string)$message, 0, 300)];
        membership_job_result_queue($GLOBALS['job_mail_kind'] ?? 'dashboard', (bool)$ok, $trigger, $entry['message']);
        if ($ok && $trigger === 'scheduled' && !empty($d['claimedMeeting'])) $d['sentForMeeting'] = $d['claimedMeeting'];
        unset($d['claimedMeeting'], $d['claimedAt'], $d['claimedTrigger'], $d['tokenHash'], $d['tokenExpires'], $d['requestedAt'], $d['requestedTest']);
        if ($ok && $trigger !== 'test') $d['lastSentAt'] = $entry['at'];
        $d['lastRun'] = $entry;
        $hist = is_array($d['history'] ?? null) ? $d['history'] : [];
        array_unshift($hist, $entry);
        $d['history'] = array_slice($hist, 0, 200);
        return $d;
    }, $kind);
}

// Emails the screenshot ($png = the PNG bytes) shown inline. A test goes only to the admin mailbox; anything else goes to
// each saved recipient in a separate message. Returns [ok, number sent, message].
function membership_dashmail_deliver($png, $trigger, $cssWidth = 1100, $percent = '', $kind = 'dashboard') {
    $set = membership_dashmail_read($kind);
    $what = membership_dashmail_kind($kind) === 'membership' ? 'Monthly Meeting' : 'Dashboard';
    if (strlen($png) < 1000 || substr($png, 0, 8) !== "\x89PNG\r\n\x1a\n") return [false, 0, 'The picture that arrived was not a valid PNG.'];
    $test = $trigger === 'test';
    $to = $test ? [membership_mail_recipient()] : membership_dashmail_recipient_list($set['recipients']);
    if (!$to) return [false, 0, 'There are no recipients saved.'];
    $cssWidth = max(300, min(1600, (int)$cssWidth ?: 1100));
    $e = function ($s) { return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); };
    $url = membership_reset_base_url('');
    $when = (new DateTime('now', new DateTimeZone('America/New_York')))->format('n/j/Y g:i A') . ' ET';
    // {{percent}} in the subject or message is the share of members renewed, read from the same Dashboard that was photographed.
    if (!preg_match('/^\d{1,3}(\.\d+)?%$/', $percent)) $percent = '';
    if ($percent === '' && strpos($set['subject'] . $set['intro'], '{{percent}}') !== false) return [false, 0, 'The renewal percentage could not be read from the Dashboard, so nothing was sent.'];
    $set['subject'] = str_replace('{{percent}}', $percent, $set['subject']);
    $set['intro'] = str_replace('{{percent}}', $percent, $set['intro']);
    $subject = ($test ? '[TEST] ' : '') . $set['subject'];
    $text = $set['intro'] . "\n\n(The $what picture is shown in this email.)" . ($set['signature'] !== '' ? "\n\n--\n" . $set['signature'] : '') . "\n\nOpen the Membership Manager: " . $url . "\nSent " . $when . "\n";
    $html = '<!DOCTYPE html><html><body style="margin:0;padding:16px;background:#ffffff;font-family:Segoe UI,Arial,sans-serif;font-size:15px;color:#1a1a1a">' .
        '<p style="margin:0 0 14px">' . nl2br($e($set['intro'])) . '</p>' .
        '<img src="cid:dashboard" alt="Membership Manager ' . $what . '" width="' . $cssWidth . '" style="display:block;width:100%;max-width:' . $cssWidth . 'px;height:auto;border:1px solid #e3e6ea">' .
        '<p style="margin:14px 0 0;font-size:13px;color:#667085"><a href="' . $e($url) . '">Open the Membership Manager</a> &middot; sent ' . $e($when) . '</p></body></html>';
    $images = ['dashboard' => [$png, 'image/png', 'dashboard.png']];
    if ($set['signature'] !== '') { // under the picture: a rule, the signature (addresses and links clickable) and the club logo
        $sig = nl2br($e($set['signature']));
        $sig = preg_replace('~https?://[^\s<]+~', '<a href="$0">$0</a>', $sig);
        $sig = preg_replace('~[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}~', '<a href="mailto:$0">$0</a>', $sig);
        $block = '<div style="margin:18px 0 0;border-top:1px solid #999;padding-top:8px;max-width:340px">' . $sig . '</div>';
        $logo = @file_get_contents(__DIR__ . '/ETCClogoWhiteBackground.png');
        if ($logo !== false && $logo !== '') {
            $images['logo'] = [$logo, 'image/png', 'etcc-logo.png'];
            $block .= '<img src="cid:logo" alt="East Tennessee Corvette Club" width="100" style="display:block;margin-top:8px;height:auto">';
        }
        $html = str_replace('<p style="margin:14px 0 0;font-size:13px', $block . '<p style="margin:14px 0 0;font-size:13px', $html);
    }
    $alt = membership_mail_build_related($text, $html, $images);
    $sent = 0; $failed = 0;
    foreach ($to as $addr) {
        if (membership_send_mail($addr, $subject, $text, '', '', $alt) === true) $sent++; else $failed++;
    }
    if ($sent === 0) return [false, 0, 'The email could not be sent (check the mail settings and the Email log).'];
    $msg = $test ? 'Test email sent to the admin mailbox.' : 'Sent to ' . $sent . ' recipient' . ($sent === 1 ? '' : 's') . ($failed ? ' (' . $failed . ' failed, see the Email log)' : '') . '.';
    return [true, $sent, $msg];
}

// What the Admin screen shows: the settings, status and a few checks (no token hashes).
function membership_dashmail_public($kind = 'dashboard') {
    $s = membership_dashmail_read($kind);
    $a = membership_auth_read();
    $list = membership_dashmail_recipient_list($s['recipients']);
    return [
        'settings' => ['enabled' => $s['enabled'], 'everyDays' => $s['everyDays'], 'daysBefore' => $s['daysBefore'], 'time' => $s['time'], 'startDate' => $s['startDate'], 'endDate' => $s['endDate'],
            'recipients' => implode("\n", $list), 'subject' => $s['subject'], 'intro' => $s['intro'], 'signature' => $s['signature']],
        'lastSentAt' => $s['lastSentAt'],
        'ended' => membership_dashmail_ended($s, time()),
        'nextDueAt' => ($s['enabled'] && $list && !membership_dashmail_ended($s, time()) && ($due = membership_dashmail_next_due($s)) !== null) ? gmdate('c', $due) : null,
        'nextMeeting' => $s['kind'] === 'membership' ? (membership_dashmail_meeting_next($s, time())['meeting'] ?? null) : null,
        'requestedAt' => $s['requestedAt'], 'requestedTest' => $s['requestedTest'], 'claimedAt' => $s['claimedAt'], 'claimedTrigger' => $s['claimedTrigger'],
        'lastPollAt' => $s['lastPollAt'], 'lastRun' => $s['lastRun'], 'history' => array_slice($s['history'], 0, 100),
        'checks' => ['syncToken' => !empty($a['syncTokenHash']), 'smtp' => membership_smtp_config() !== null],
    ];
}

// ---- Insurance waiver job: on a schedule, the club computer processes new waiver emails from the membership mailbox Inbox
// (sync/waivers_download.py) and reports how many it saved; the site records the run and can email a short notice with
// the count only. Redacting and uploading to ClubExpress stay manual. It is asked for through the same poll as the emails
// above and shares their schedule rules (every N days at a time, optional start and end). State: data/waiver-job.json.
const MEMBERSHIP_WAIVER_MAILBOX = 'etccwebsite.membership@gmail.com';
const MEMBERSHIP_WAIVER_FOLDER = 'Insurance Waivers';
// Extra senders whose OneDrive links the club computer may open, besides the club's own etccwebsite.*@gmail.com addresses:
// exact addresses or domains, up to 10. Invalid entries are dropped when read (membership_waiver_save refuses them).
function membership_waiver_trust_ok($t) { return filter_var($t, FILTER_VALIDATE_EMAIL) !== false || preg_match('/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i', $t) === 1; }
function membership_waiver_trust_list($v) {
    $items = is_array($v) ? $v : preg_split('/[\s,;]+/', (string)$v, -1, PREG_SPLIT_NO_EMPTY);
    $out = [];
    foreach ($items as $t) {
        $t = strtolower(trim((string)$t));
        if ($t === '' || !membership_waiver_trust_ok($t) || in_array($t, $out, true)) continue;
        $out[] = $t;
    }
    return array_slice($out, 0, 10);
}
const MEMBERSHIP_WAIVER_SCAN = ['Inbox', 'Junk Mail']; // the mailbox folders searched for waiver emails by default
// A list typed one per line (or an array): up to 10 distinct folder names; none valid = the default.
function membership_waiver_scan_list($v) {
    $items = is_array($v) ? $v : preg_split('/[\r\n,;]+/', (string)$v, -1, PREG_SPLIT_NO_EMPTY);
    $out = []; $seen = [];
    foreach ($items as $f) {
        $f = trim((string)$f);
        if (!membership_waiver_folder_ok($f) || isset($seen[strtolower($f)])) continue;
        $seen[strtolower($f)] = true; $out[] = $f;
    }
    return $out ? array_slice($out, 0, 10) : MEMBERSHIP_WAIVER_SCAN;
}
function membership_waiver_folder_ok($f) { return is_string($f) && preg_match('/^[^"\\\\\x00-\x1f*%]{1,100}$/', $f) === 1 && trim($f) !== ''; }

function membership_waiver_file() { return membership_data_dir() . '/waiver-job.json'; }

function membership_waiver_read() {
    $d = membership_read_json(membership_waiver_file(), []);
    if (!is_array($d)) $d = [];
    $every = (int)($d['everyDays'] ?? 1);
    $time = (string)($d['time'] ?? '07:00');
    $hours = (int)($d['everyHours'] ?? 0);
    return [
        'kind' => 'waivers',
        'everyHours' => ($hours >= 1 && $hours <= 23) ? $hours : 0, // 0 = every N days at a time instead
        'readFrom' => filter_var((string)($d['readFrom'] ?? ''), FILTER_VALIDATE_EMAIL) ? (string)$d['readFrom'] : MEMBERSHIP_WAIVER_MAILBOX,
        'folder' => membership_waiver_folder_ok($d['folder'] ?? '') ? (string)$d['folder'] : MEMBERSHIP_WAIVER_FOLDER,
        'scanFolders' => membership_waiver_scan_list($d['scanFolders'] ?? null),
        'trustedSenders' => membership_waiver_trust_list($d['trustedSenders'] ?? []),
        'onlyWhenFound' => !empty($d['onlyWhenFound']), // email results only for runs that found a waiver email to process
        'enabled' => !empty($d['enabled']),
        'everyDays' => ($every >= 1 && $every <= 30) ? $every : 1,
        'time' => preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $time) ? $time : '07:00',
        'startDate' => membership_dashmail_date_ok($d['startDate'] ?? '') ? (string)$d['startDate'] : '',
        'endDate' => membership_dashmail_date_ok($d['endDate'] ?? '') ? (string)$d['endDate'] : '',
        'recipients' => (string)($d['recipients'] ?? ''),
        'unnotified' => max(0, (int)($d['unnotified'] ?? 0)), // saved waivers whose notice has not gone out yet
        'lastSentAt' => $d['lastSentAt'] ?? null, // the last successful run (the name the shared schedule code reads)
        'requestedAt' => $d['requestedAt'] ?? null,
        'claimedAt' => $d['claimedAt'] ?? null,
        'claimedTrigger' => $d['claimedTrigger'] ?? null,
        'lastPollAt' => $d['lastPollAt'] ?? null,
        'lastRun' => is_array($d['lastRun'] ?? null) ? $d['lastRun'] : null,
        'history' => is_array($d['history'] ?? null) ? $d['history'] : [],
    ];
}

function membership_waiver_update($fn) {
    $file = membership_waiver_file();
    return membership_with_lock($file, function () use ($file, $fn) {
        $d = membership_read_json($file, []);
        if (!is_array($d)) $d = [];
        $out = $fn($d);
        if ($out === false) return false;
        return membership_write_json($file, $out) ? true : false;
    });
}

// Returns '' or an error message. Recipients are optional: with none, runs are only recorded.
function membership_waiver_save($enabled, $everyDays, $time, $recipients, $startDate = '', $endDate = '', $readFrom = null, $folder = null, $everyHours = null, $onlyWhenFound = null, $scanFolders = null, $trustedSenders = null, $purgeDays = null) {
    if ($purgeDays !== null && ((int)$purgeDays < 0 || (int)$purgeDays > 3650)) return 'Keep recent runs for 0 to 3650 days (0 = keep them all).';
    $purgeDays = $purgeDays === null ? null : (int)$purgeDays;
    if ($trustedSenders !== null) {
        $given = array_values(array_filter(preg_split('/[\s,;]+/', (string)$trustedSenders, -1, PREG_SPLIT_NO_EMPTY), 'strlen'));
        foreach ($given as $t) { if (!membership_waiver_trust_ok(strtolower($t))) return 'Trusted senders must be email addresses or domains (for example a@example.org or example.org): ' . mb_substr($t, 0, 60) . ' is not.'; }
        if (count($given) > 10) return 'List up to 10 trusted senders.';
        $trustedSenders = membership_waiver_trust_list($given);
    }
    if ($scanFolders !== null) {
        $given = is_array($scanFolders) ? $scanFolders : preg_split('/[\r\n,;]+/', (string)$scanFolders, -1, PREG_SPLIT_NO_EMPTY);
        foreach ($given as $f) { if (trim((string)$f) !== '' && !membership_waiver_folder_ok(trim((string)$f))) return 'A folder to scan is not valid: use names up to 100 characters, without quotes or backslashes.'; }
        if (count(array_filter(array_map('trim', array_map('strval', $given)), 'strlen')) > 10) return 'Scan up to 10 folders.';
        $scanFolders = membership_waiver_scan_list($scanFolders);
    }
    if ($everyHours !== null && ((int)$everyHours < 0 || (int)$everyHours > 23)) return 'Choose how often to run: every 1 to 23 hours, or use days.';
    $everyHours = $everyHours === null ? null : (int)$everyHours;
    if ($everyHours) $everyDays = max(1, min(30, (int)$everyDays ?: 1)); // the days setting is kept but not used
    $readFrom = $readFrom === null ? null : (trim((string)$readFrom) ?: MEMBERSHIP_WAIVER_MAILBOX);
    $folder = $folder === null ? null : (trim((string)$folder) ?: MEMBERSHIP_WAIVER_FOLDER);
    if ($readFrom !== null && !filter_var($readFrom, FILTER_VALIDATE_EMAIL)) return 'Enter a valid email address to read from.';
    if ($folder !== null && !membership_waiver_folder_ok($folder)) return 'Enter a folder name up to 100 characters, without quotes or backslashes.';
    $everyDays = (int)$everyDays; $time = trim((string)$time);
    $startDate = trim((string)$startDate); $endDate = trim((string)$endDate);
    if ($startDate !== '' && !membership_dashmail_date_ok($startDate)) return 'Choose a valid start date, or leave it blank.';
    if ($endDate !== '' && !membership_dashmail_date_ok($endDate)) return 'Choose a valid end date, or leave it blank to keep running.';
    if ($startDate !== '' && $endDate !== '' && $endDate < $startDate) return 'The end date must be on or after the start date.';
    if ($everyDays < 1 || $everyDays > 30) return 'Choose how often to run: every 1 to 30 days.';
    if (!preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $time)) return 'Choose a valid time of day.';
    // $recipients is ignored: results go out in the job result email (membership_waiver_migrate_notice_list moved the old list there).
    $ok = membership_waiver_update(function ($d) use ($enabled, $everyDays, $time, $startDate, $endDate, $readFrom, $folder, $everyHours, $onlyWhenFound, $scanFolders, $trustedSenders, $purgeDays) {
        if ($purgeDays !== null) $d['purgeDays'] = $purgeDays;
        if ($trustedSenders !== null) $d['trustedSenders'] = $trustedSenders;
        if ($scanFolders !== null) $d['scanFolders'] = $scanFolders;
        if ($everyHours !== null) $d['everyHours'] = $everyHours;
        if ($onlyWhenFound !== null) $d['onlyWhenFound'] = (bool)$onlyWhenFound;
        if ($readFrom !== null) $d['readFrom'] = strtolower($readFrom);
        if ($folder !== null) $d['folder'] = $folder;
        $d['enabled'] = (bool)$enabled; $d['everyDays'] = $everyDays; $d['time'] = $time;
        $d['startDate'] = $startDate; $d['endDate'] = $endDate;
        return $d;
    });
    return $ok ? '' : 'Could not save. Nothing was changed.';
}

// When the next scheduled waiver run is due. Every N hours: N hours after the last run of any kind (right away if there
// has been none), not before midnight Eastern of the start date. Otherwise the shared "every N days at a time" rule.
function membership_waiver_next_due($set, $now = null) {
    if (empty($set['everyHours'])) return membership_dashmail_next_due($set, $now);
    $now = $now === null ? time() : $now;
    $last = !empty($set['lastRun']['at']) ? (int)strtotime($set['lastRun']['at']) : 0;
    $ts = $last ? $last + $set['everyHours'] * 3600 : $now;
    if ($set['startDate'] !== '') {
        $start = (new DateTime($set['startDate'] . ' 00:00', new DateTimeZone('America/New_York')))->getTimestamp();
        if ($ts < $start) $ts = $start;
    }
    return $ts;
}

function membership_waiver_due($set, $now) {
    if (!$set['enabled'] || membership_dashmail_ended($set, $now)) return false;
    $lr = $set['lastRun'];
    // A failed attempt is retried at most once an hour.
    if ($lr && empty($lr['ok']) && !empty($lr['at']) && $now - (int)strtotime($lr['at']) < 3600) return false;
    return $now >= membership_waiver_next_due($set, $now);
}

// A claimed job whose result never arrived: records it as a failed run and releases the claim (a pending "run now"
// request stays, so it is tried again).
function membership_lost_run(&$d, $job) {
    $entry = ['at' => gmdate('c'), 'ok' => false, 'trigger' => (string)($d['claimedTrigger'] ?? 'scheduled'), 'saved' => 0, 'sent' => 0,
        'message' => 'The club computer started this run but never reported a result.'];
    $hist = is_array($d['history'] ?? null) ? $d['history'] : [];
    array_unshift($hist, $entry);
    $d['history'] = array_slice($hist, 0, 200);
    $d['lastRun'] = $entry;
    membership_job_result_queue($job, false, $entry['trigger'], $entry['message']);
    unset($d['claimedAt'], $d['claimedTrigger']);
}

// "Run now": records a request; the club computer's next poll claims it.
function membership_waiver_request() {
    return membership_waiver_update(function ($d) {
        unset($d['claimedAt'], $d['claimedTrigger']);
        $d['requestedAt'] = gmdate('c');
        return $d;
    });
}

// Asked by every poll. When a run is requested or due, returns ['trigger' => 'manual'|'scheduled'] once; a claim older
// than 30 minutes counts as lost.
function membership_waiver_claim() {
    $result = false;
    membership_waiver_update(function ($d) use (&$result) {
        $set = membership_waiver_read();
        $now = time();
        $d['lastPollAt'] = gmdate('c', $now);
        if (!empty($set['claimedAt']) && $now - (int)strtotime($set['claimedAt']) < 1800) return $d;
        if (!empty($set['claimedAt'])) { membership_lost_run($d, 'waivers'); $set['lastRun'] = $d['lastRun']; }
        $trigger = !empty($set['requestedAt']) ? 'manual' : (membership_waiver_due($set, $now) ? 'scheduled' : false);
        if ($trigger === false) return $d;
        $d['claimedAt'] = gmdate('c', $now);
        $d['claimedTrigger'] = $trigger;
        $result = ['trigger' => $trigger, 'readFrom' => $set['readFrom'], 'folder' => $set['folder'], 'scanFolders' => $set['scanFolders'], 'trustedSenders' => $set['trustedSenders'], 'roster' => membership_waiver_roster()];
        return $d;
    });
    return $result;
}

// The earlier separate "notice of new waivers" email (count only) was merged into the job result email. Its recipients
// move into the waiver job's result-email list once, here, so nobody who got the notice stops hearing about waivers; the old
// list is then cleared. Called when Admin opens. Returns true when it moved anything.
function membership_waiver_migrate_notice_list() {
    $d = membership_read_json(membership_waiver_file(), []);
    $legacy = membership_dashmail_recipient_list(is_array($d) ? (string)($d['recipients'] ?? '') : '');
    if (!$legacy) return false;
    $set = membership_job_notify_read();
    $have = membership_dashmail_recipient_list($set['to']['waivers']);
    if (!$have) $have = [membership_mail_recipient()]; // blank meant the admin mailbox
    $merged = membership_dashmail_recipient_list(implode("\n", array_merge($have, $legacy)));
    $mode = $set['jobs']['waivers'] === 'off' ? 'all' : $set['jobs']['waivers']; // they were getting a notice, so keep results on
    if (membership_job_notify_save('waivers', $mode, implode("\n", $merged)) !== '') return false;
    return membership_waiver_update(function ($d) { $d['recipients'] = ''; return $d; });
}

// The email's text for the "View email" window: control characters removed, anything card-like hidden again.
function membership_waiver_email_parts($e) {
    $text = preg_replace('/[\x00-\x08\x0B-\x1F\x7F]/', '', (string)($e['body'] ?? ''));
    $text = mb_substr(preg_replace('/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/', '[number hidden]', (string)$text), 0, 4000);
    $files = [];
    foreach (array_slice(is_array($e['attachments'] ?? null) ? $e['attachments'] : [], 0, 20) as $n) { $n = mb_substr(membership_clean_str($n), 0, 150); if ($n !== '') $files[] = $n; }
    return [$text, $files];
}

// Fills the text and attachment names into history entries recorded without them (sent from the saved copies on the club
// computer), matched by message id. Returns how many entries were filled.
function membership_waiver_backfill($list) {
    $byId = [];
    foreach (array_slice(is_array($list) ? $list : [], 0, 50) as $e) {
        if (!is_array($e)) continue;
        $mid = trim((string)($e['messageId'] ?? ''), " <>\t\r\n");
        if ($mid !== '') $byId[$mid] = membership_waiver_email_parts($e);
    }
    $filled = 0;
    membership_waiver_update(function ($d) use ($byId, &$filled) {
        foreach ($d['history'] ?? [] as $i => $run) {
            foreach ($run['emailList'] ?? [] as $k => $m) {
                if (isset($m['body']) || empty($m['messageId']) || !isset($byId[$m['messageId']])) continue;
                list($text, $files) = $byId[$m['messageId']];
                $d['history'][$i]['emailList'][$k]['body'] = $text;
                $d['history'][$i]['emailList'][$k]['attachments'] = $files;
                $filled++;
            }
        }
        return $filled ? $d : false;
    });
    return $filled;
}

// Records how the claimed run ended and queues its result email. $saved = new PDFs this run (some may be saved even when
// it failed). Returns [ok, message].
function membership_waiver_finish($ok, $saved, $error = '', $stats = []) {
    $set = membership_waiver_read();
    $saved = max(0, min(1000, (int)$saved));
    $ok = (bool)$ok;
    // Counts from the club computer (null = it could not say). "Added" is the rise in verified member profiles since the
    // last run that reported a total; the upload itself is done by a person (waivers-upload.js).
    $num = function ($k) use ($stats) { return isset($stats[$k]) && is_numeric($stats[$k]) ? max(0, min(100000, (int)$stats[$k])) : null; };
    $emails = $num('emails'); $forms = $num('forms'); $profiles = $num('profiles'); $waiting = $num('waiting');
    $before = null;
    foreach ($set['history'] as $h) { if (isset($h['profiles'])) { $before = (int)$h['profiles']; break; } }
    $added = ($profiles !== null && $before !== null) ? max(0, $profiles - $before) : null;
    $message = ($emails !== null ? 'Waiver emails found: ' . $emails . '.' : '')
        . ($saved > 0 ? ' New waiver PDFs saved: ' . $saved . '.' : '')
        . ($added !== null ? ' Added to member profiles since the last run: ' . $added . '.' : '');
    // When each waiver email found in this run was sent, and what happened to it in Gmail.
    $emailDates = [];
    foreach (array_slice(is_array($stats['emailDates'] ?? null) ? $stats['emailDates'] : [], 0, 50) as $d) {
        $t = is_string($d) ? strtotime($d) : false;
        if ($t !== false) $emailDates[] = gmdate('c', $t);
    }
    $filed = $num('filed'); $noPdf = $num('noPdf'); $kept = $num('kept');
    // Who sent each found email and its subject, for the history (Admin only), plus its message id for the Gmail link.
    $emailList = [];
    foreach (array_slice(is_array($stats['emailList'] ?? null) ? $stats['emailList'] : [], 0, 50) as $e) {
        if (!is_array($e)) continue;
        $t = strtotime((string)($e['date'] ?? ''));
        $mid = trim((string)($e['messageId'] ?? ''), " <>\t\r\n");
        $names = [];
        foreach (array_slice(is_array($e['members'] ?? null) ? $e['members'] : [], 0, 20) as $n) { $n = mb_substr(membership_clean_str($n), 0, 120); if ($n !== '') $names[] = $n; }
        list($text, $files) = membership_waiver_email_parts($e);
        $pdfs = [];
        foreach (array_slice(is_array($e['files'] ?? null) ? $e['files'] : [], 0, 20) as $f) { $f = membership_waiver_pdf_name($f); if ($f !== '') $pdfs[] = $f; }
        $profs = [];
        foreach (array_slice(is_array($e['profiles'] ?? null) ? $e['profiles'] : [], 0, 20, true) as $k => $v) { if (ctype_digit((string)$v)) $profs[mb_substr(membership_clean_str($k), 0, 150)] = (string)$v; }
        $emailList[] = ['body' => $text, 'attachments' => $files, 'files' => $pdfs, 'profiles' => $profs, 'members' => $names, 'date' => $t !== false ? gmdate('c', $t) : '', 'from' => mb_substr(membership_clean_str($e['from'] ?? ''), 0, 200),
            'subject' => mb_substr(membership_clean_str($e['subject'] ?? ''), 0, 200), 'messageId' => preg_match('/^[^<>"\s]{3,250}$/', $mid) ? $mid : ''];
    }
    if ($filed !== null) $message .= ' Filed in the ' . $set['folder'] . ' folder: ' . $filed . '.';
    if ($noPdf) $message .= ' Of those, with no waiver PDF: ' . $noPdf . '.';
    if ($kept) $message .= ' Left where found: ' . $kept . '.';
    $message = trim($message);
    if (!$ok) $message = trim($message . ' ' . (membership_clean_str($error) ?: 'The download failed.'));
    $sent = 0; // kept in each history row (it once counted the separate notice email, which no longer exists)
    $message = mb_substr(trim($message), 0, 500);
    // With "only when a waiver email is found" on, a successful run that found none sends no result email. A failed run still
    // does (per the result email setting), because a failure is worth knowing about even when nothing was found.
    $quiet = $set['onlyWhenFound'] && $ok && $emails === 0;
    // ONE email per run: the job result email (Job result email setting) carries the count, any error and how to fix it,
    // and the names and links. Admin-only content, so its list is for people allowed to see member names.
    $review = $saved > 0 ? "\n" . $saved . " new waiver PDF" . ($saved === 1 ? ' is' : 's are') . " waiting for review. They are saved in the insurance waiver folder on the club computer; nothing has been redacted or uploaded to ClubExpress: each form has to be matched to its signer(s) first.\n" : '';
    if (!$quiet) membership_job_result_queue('waivers', (bool)$ok, (string)($set['claimedTrigger'] ?? 'manual'), $message, $review . membership_waiver_names_text($emailList) . membership_waiver_log_text($stats));
    $counts = ['account' => $set['readFrom'], 'emailList' => $emailList, 'emailDates' => $emailDates, 'filed' => $filed, 'noPdf' => $noPdf, 'kept' => $kept, 'emails' => $emails, 'forms' => $forms, 'profiles' => $profiles, 'added' => $added, 'waiting' => $waiting];
    membership_waiver_update(function ($d) use ($ok, $saved, $sent, $message, $counts) {
        $trigger = (string)($d['claimedTrigger'] ?? 'manual');
        $entry = ['at' => gmdate('c'), 'ok' => $ok, 'trigger' => $trigger, 'saved' => $saved, 'sent' => $sent, 'message' => $message] + $counts;
        unset($d['claimedAt'], $d['claimedTrigger'], $d['requestedAt']);
        if ($ok) $d['lastSentAt'] = $entry['at'];
        unset($d['unnotified']);
        $d['lastRun'] = $entry;
        $hist = is_array($d['history'] ?? null) ? $d['history'] : [];
        array_unshift($hist, $entry);
        $d['history'] = array_slice($hist, 0, 200);
        return $d;
    });
    return [$ok, $message];
}

// What the Admin screen shows.
function membership_waiver_public() {
    $s = membership_waiver_read();
    $a = membership_auth_read();
    $ended = membership_dashmail_ended($s, time());
    return [
        'settings' => ['purgeDays' => $s['purgeDays'], 'onlyWhenFound' => $s['onlyWhenFound'], 'everyHours' => $s['everyHours'], 'readFrom' => $s['readFrom'], 'folder' => $s['folder'], 'scanFolders' => implode("\n", $s['scanFolders']), 'trustedSenders' => implode("\n", $s['trustedSenders']), 'enabled' => $s['enabled'], 'everyDays' => $s['everyDays'], 'time' => $s['time'], 'startDate' => $s['startDate'], 'endDate' => $s['endDate']],
        'lastSentAt' => $s['lastSentAt'], 'ended' => $ended,
        'nextDueAt' => ($s['enabled'] && !$ended) ? gmdate('c', membership_waiver_next_due($s)) : null,
        'requestedAt' => $s['requestedAt'], 'claimedAt' => $s['claimedAt'], 'lastPollAt' => $s['lastPollAt'],
        'history' => array_slice($s['history'], 0, 100),
        'checks' => ['syncToken' => !empty($a['syncTokenHash']), 'smtp' => membership_smtp_config() !== null],
    ];
}

// ---- Job result emails (set in each job's own Admin card): for each job, email nothing, only failures, or every run, with why
// it failed and how to correct it. Results are queued while a job is being recorded and sent after the request has
// finished its work, so no email is ever sent while a data file is locked. State: data/job-notify.json.
const MEMBERSHIP_JOBS = ['sync' => 'Data import', 'dashboard' => 'Dashboard email', 'membership' => 'Membership email', 'waivers' => 'Insurance waivers', 'reeder' => 'Reeder Rewards email'];

function membership_job_notify_file() { return membership_data_dir() . '/job-notify.json'; }

function membership_job_notify_read() {
    $d = membership_read_json(membership_job_notify_file(), []);
    if (!is_array($d)) $d = [];
    $jobs = []; $to = [];
    foreach (MEMBERSHIP_JOBS as $k => $_) {
        $v = $d['jobs'][$k] ?? 'off';
        $jobs[$k] = in_array($v, ['off', 'fail', 'all'], true) ? $v : 'off';
        $to[$k] = (string)($d['to'][$k] ?? ($d['recipients'] ?? '')); // 'recipients' = the earlier one-list setting
    }
    return ['jobs' => $jobs, 'to' => $to];
}

// Saves one job's setting (each job's card has its own). Returns '' or an error message. Blank recipients = the admin mailbox.
function membership_job_notify_save($job, $mode, $recipients) {
    if (!isset(MEMBERSHIP_JOBS[$job]) || !in_array($mode, ['off', 'fail', 'all'], true)) return 'Choose Off, Failures only or Every run.';
    $bad = [];
    foreach (preg_split('/[\s,;]+/', (string)$recipients, -1, PREG_SPLIT_NO_EMPTY) as $e) { if (!filter_var($e, FILTER_VALIDATE_EMAIL)) $bad[] = $e; }
    if ($bad) return 'These are not valid email addresses: ' . implode(', ', array_slice($bad, 0, 5)) . '.';
    $list = implode("\n", membership_dashmail_recipient_list($recipients));
    $file = membership_job_notify_file();
    $ok = membership_with_lock($file, function () use ($file, $job, $mode, $list) {
        $set = membership_job_notify_read();
        $set['jobs'][$job] = $mode; $set['to'][$job] = $list;
        return membership_write_json($file, $set) ? true : false;
    });
    return $ok ? '' : 'Could not save. Nothing was changed.';
}

// What to do about a failure: the same table the screen uses (job-fixes.json).
function membership_job_fix($message) {
    $fixes = json_decode((string)@file_get_contents(__DIR__ . '/job-fixes.json'), true);
    foreach (is_array($fixes) ? $fixes : [] as $f) { if (@preg_match('~' . $f[0] . '~i', (string)$message) === 1) return $f[1]; }
    return 'See the job history in Admin and the Email log.';
}

// $extra = more lines for the email only (not stored in the history message).
function membership_job_result_queue($job, $ok, $trigger, $message, $extra = '') {
    if (!isset(MEMBERSHIP_JOBS[$job])) return;
    if (empty($GLOBALS['job_mail_results'])) {
        $GLOBALS['job_mail_results'] = [];
        register_shutdown_function('membership_job_results_send');
    }
    $GLOBALS['job_mail_results'][] = ['job' => $job, 'ok' => (bool)$ok, 'trigger' => (string)$trigger, 'message' => (string)$message, 'extra' => (string)$extra, 'at' => time()];
}

function membership_job_results_send() {
    try {
        $queue = $GLOBALS['job_mail_results'] ?? [];
        $GLOBALS['job_mail_results'] = [];
        if (!$queue) return;
        $set = membership_job_notify_read();
        $due = array_filter($queue, function ($r) use ($set) { $m = $set['jobs'][$r['job']]; return $m === 'all' || ($m === 'fail' && !$r['ok']); });
        if (!$due) return;
        require_once __DIR__ . '/mailer.php';
        if (membership_smtp_config() === null) {
            global $SMTP_HOST, $SMTP_PORT, $SMTP_USER, $SMTP_PASS, $SMTP_FROM;
            @include __DIR__ . '/secrets.php';
        }
        foreach ($due as $r) {
            $to = membership_dashmail_recipient_list($set['to'][$r['job']]);
            if (!$to) $to = [membership_mail_recipient()];
            $name = MEMBERSHIP_JOBS[$r['job']];
            $subject = $name . ': ' . ($r['ok'] ? 'succeeded' : 'FAILED');
            $when = new DateTime('@' . $r['at']);
            $when->setTimezone(new DateTimeZone('America/New_York'));
            $text = "Job: " . $name . "\nWhen: " . $when->format('n/j/Y g:i A T') . "\nStarted by: " . ($r['trigger'] ?: 'unknown') .
                "\nResult: " . ($r['ok'] ? 'Succeeded' : 'FAILED') . "\nDetails: " . ($r['message'] ?: '(none)') .
                ($r['ok'] ? '' : "\nHow to correct: " . membership_job_fix($r['message'])) . "\n" . ($r['extra'] ?? '');
            foreach ($to as $addr) membership_send_mail($addr, $subject, $text);
        }
    } catch (Throwable $e) { /* a notice must never break the job that caused it */ }
}

// Removes one row from a job's run history (Admin "Delete" button), found by its time and message. Only the history row
// goes: schedules, last-run times and any email already sent are left alone. Returns true when a row was removed.
function membership_job_history_delete($job, $at, $message) {
    $found = false;
    $drop = function ($rows) use ($at, $message, &$found) {
        $out = [];
        foreach (is_array($rows) ? $rows : [] as $r) {
            if (!$found && (string)($r['at'] ?? '') === $at && (string)($r['message'] ?? ($r['note'] ?? '')) === $message) { $found = true; continue; }
            $out[] = $r;
        }
        return $out;
    };
    if ($job === 'waivers' || $job === 'dashboard' || $job === 'membership') {
        $fn = function ($d) use ($drop, &$found) { $d['history'] = $drop($d['history'] ?? []); return $found ? $d : false; };
        if ($job === 'waivers') membership_waiver_update($fn); else membership_dashmail_update($fn, $job);
    } elseif ($job === 'sync' || $job === 'reeder') {
        $file = $job === 'sync' ? membership_sync_log_file() : membership_reeder_history_file();
        membership_with_lock($file, function () use ($file, $drop, &$found) {
            $rows = $drop(membership_read_json($file, []));
            return $found ? membership_write_json($file, $rows) : true;
        });
    }
    return $found;
}

// Website access history and the insurance waiver result-email helpers (kept in their own file: lib.php is near the size
// the host's FTP stops accepting reliably).
require_once __DIR__ . '/lib-extra.php';
