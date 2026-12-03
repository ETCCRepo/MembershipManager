<?php
// Minimal, dependency-free authenticated SMTP sender for the "forgot password" emails and the Developer menu's
// test email. Same settings as the CarShow app, in secrets.php (gitignored; see secrets.example.php):
//   $SMTP_HOST, $SMTP_PORT, $SMTP_USER, $SMTP_PASS, $SMTP_FROM   (a mailbox created in Hostinger hPanel > Emails)
//   $RECOVERY_EMAIL   optional: who receives reset links (default etccwebsite.webmanager@gmail.com)
// Port 465 is implicit TLS, anything else (587) is STARTTLS. PHP's raw mail() is deliberately NOT used: on this
// hosting it reports success while silently failing to deliver to Gmail (no SPF/DKIM behind it).
// The recipient is ALWAYS $RECOVERY_EMAIL — never a value from a request — so the pages cannot be used to spam
// other people or to probe for addresses.

function membership_mail_recipient() {
    global $RECOVERY_EMAIL;
    $r = trim((string)($RECOVERY_EMAIL ?? ''));
    return $r !== '' ? $r : 'etccwebsite.webmanager@gmail.com';
}

function membership_mail_header_safe($s) {
    return trim(preg_replace('/[\r\n]+/', ' ', (string)$s));
}

// The SMTP settings from secrets.php, or null if they are not (fully) set.
function membership_smtp_config() {
    global $SMTP_HOST, $SMTP_PORT, $SMTP_USER, $SMTP_PASS, $SMTP_FROM;
    if (empty($SMTP_HOST) || empty($SMTP_USER) || empty($SMTP_PASS)) return null;
    $port = !empty($SMTP_PORT) ? (int)$SMTP_PORT : 465;
    return ['host' => (string)$SMTP_HOST, 'port' => $port, 'secure' => $port === 465 ? 'ssl' : 'tls',
        'username' => (string)$SMTP_USER, 'password' => (string)$SMTP_PASS, 'from' => !empty($SMTP_FROM) ? (string)$SMTP_FROM : (string)$SMTP_USER,
        'fromName' => 'ETCC Membership Manager'];
}

// Returns true, or a string describing why the message could not be sent. EVERY email the site sends goes through here,
// so this is the one place each send (or failed send) is written to the Admin -> Email log (membership_email_log_add).
// $cc / $bcc are optional comma-separated address lists.
// $alt (optional) is a ready-made HTML message from membership_mail_build_related(); $body is then its plain-text copy,
// which is also what the Email log keeps.
function membership_send_mail($to, $subject, $body, $cc = '', $bcc = '', $alt = null) {
    $to = membership_mail_header_safe($to); $subject = membership_mail_header_safe($subject);
    $cc = membership_mail_header_safe($cc); $bcc = membership_mail_header_safe($bcc);
    $cfg = membership_smtp_config();
    $result = $cfg === null ? 'Email is not set up: add the SMTP settings to secrets.php (see secrets.example.php).'
        : membership_smtp_send($cfg, $to, $subject, $body, $cc, $bcc, $alt);
    if (function_exists('membership_email_log_add')) membership_email_log_add($to, $cc, $bcc, $subject, $body, $result);
    return $result;
}

// Reads one SMTP reply; multi-line replies ("250-...") end at "250 ...".
function membership_smtp_read($fp) {
    $data = '';
    while (($line = fgets($fp, 1024)) !== false) {
        $data .= $line;
        if (preg_match('/^\d{3}( |$)/', $line)) break;
    }
    return $data;
}

// $label is used in errors instead of the command, so credentials can never end up in a message.
function membership_smtp_cmd($fp, $cmd, $expect, $label) {
    fwrite($fp, $cmd . "\r\n");
    $resp = membership_smtp_read($fp);
    if (!in_array((int)substr($resp, 0, 3), (array)$expect, true)) {
        throw new Exception("Mail server rejected $label: " . trim(substr($resp, 0, 200)));
    }
    return $resp;
}

// A multipart/related message: a plain-text and an HTML version, with images shown inline in the HTML (<img src="cid:name">).
// $images = [cid => [bytes, mime type, file name]]. Returns ['contentType' => header value, 'body' => message body] for $alt.
function membership_mail_build_related($text, $html, $images) {
    $outer = 'mm_' . bin2hex(random_bytes(8)); $inner = 'mm_' . bin2hex(random_bytes(8));
    $enc = function ($s) { return chunk_split(base64_encode((string)$s), 76, "\r\n"); };
    $body = "--$outer\r\nContent-Type: multipart/alternative; boundary=\"$inner\"\r\n\r\n" .
        "--$inner\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n" . $enc($text) .
        "--$inner\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n" . $enc($html) .
        "--$inner--\r\n";
    foreach ($images as $cid => $img) {
        $name = preg_replace('/[^A-Za-z0-9._-]/', '_', (string)$img[2]);
        $body .= "--$outer\r\nContent-Type: " . $img[1] . "; name=\"$name\"\r\nContent-Transfer-Encoding: base64\r\nContent-ID: <$cid>\r\n" .
            "Content-Disposition: inline; filename=\"$name\"\r\n\r\n" . $enc($img[0]);
    }
    $body .= "--$outer--\r\n";
    return ['contentType' => "multipart/related; boundary=\"$outer\"", 'body' => $body];
}

function membership_smtp_send($cfg, $to, $subject, $body, $cc = '', $bcc = '', $alt = null) {
    $host = (string)$cfg['host'];
    $port = (int)($cfg['port'] ?? 465);
    $secure = strtolower((string)($cfg['secure'] ?? 'ssl'));
    $from = membership_mail_header_safe($cfg['from'] ?? ($cfg['username'] ?? ''));
    $fromName = str_replace('"', '', membership_mail_header_safe($cfg['fromName'] ?? 'ETCC Membership Manager'));
    if ($from === '') return 'Set $SMTP_FROM (or $SMTP_USER) in secrets.php.';
    $fp = null;
    try {
        $ctx = stream_context_create(['ssl' => ['verify_peer' => true, 'verify_peer_name' => true]]);
        $fp = @stream_socket_client(($secure === 'ssl' ? 'ssl://' : 'tcp://') . $host . ':' . $port, $errno, $errstr, 15, STREAM_CLIENT_CONNECT, $ctx);
        if (!$fp) return "Could not connect to the mail server ($errstr).";
        stream_set_timeout($fp, 15);
        membership_smtp_read($fp); // greeting
        $me = preg_replace('/[^a-z0-9.\-]/i', '', $_SERVER['SERVER_NAME'] ?? 'localhost') ?: 'localhost';
        membership_smtp_cmd($fp, "EHLO $me", 250, 'EHLO');
        if ($secure === 'tls') {
            membership_smtp_cmd($fp, 'STARTTLS', 220, 'STARTTLS');
            if (!@stream_socket_enable_crypto($fp, true, STREAM_CRYPTO_METHOD_TLS_CLIENT)) return 'Could not start TLS with the mail server.';
            membership_smtp_cmd($fp, "EHLO $me", 250, 'EHLO');
        }
        membership_smtp_cmd($fp, 'AUTH LOGIN', 334, 'AUTH');
        membership_smtp_cmd($fp, base64_encode((string)$cfg['username']), 334, 'the SMTP username');
        membership_smtp_cmd($fp, base64_encode((string)($cfg['password'] ?? '')), 235, 'the SMTP password');
        membership_smtp_cmd($fp, "MAIL FROM:<$from>", 250, 'the From address');
        membership_smtp_cmd($fp, "RCPT TO:<$to>", [250, 251], 'the recipient');
        foreach ([$cc, $bcc] as $list) {
            foreach (array_filter(array_map('trim', explode(',', (string)$list))) as $extra) {
                if (filter_var($extra, FILTER_VALIDATE_EMAIL)) membership_smtp_cmd($fp, "RCPT TO:<$extra>", [250, 251], 'a Cc/Bcc recipient');
            }
        }
        membership_smtp_cmd($fp, 'DATA', 354, 'DATA');
        $headers = "From: \"$fromName\" <$from>\r\nTo: <$to>\r\n" . ($cc !== '' ? "Cc: $cc\r\n" : '') . "Subject: =?UTF-8?B?" . base64_encode($subject) . "?=\r\n" .
            'Date: ' . date('r') . "\r\nMessage-ID: <" . bin2hex(random_bytes(8)) . '@' . $me . ">\r\n" .
            "MIME-Version: 1.0\r\n" . ($alt ? 'Content-Type: ' . $alt['contentType'] : "Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit");
        $text = preg_replace('/^\./m', '..', preg_replace('/\r\n|\r|\n/', "\r\n", $alt ? $alt['body'] : $body)); // normalize + dot-stuff
        membership_smtp_cmd($fp, $headers . "\r\n\r\n" . $text . "\r\n.", 250, 'the message');
        @fwrite($fp, "QUIT\r\n");
        return true;
    } catch (Exception $e) {
        return $e->getMessage();
    } finally {
        if (is_resource($fp)) fclose($fp);
    }
}
