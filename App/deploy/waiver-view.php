<?php
// Opened from the links in the insurance waiver result email. Admin only: you must be signed in to the Membership Manager
// with Admin unlocked (the forms hold personal details).
//   waiver-view.php?e=<id>   one found waiver email (sender, subject, text, its PDFs) from the job history
//   waiver-view.php?f=<name> one waiver PDF the club computer uploaded (data/waiver-pdfs/)
require __DIR__ . '/lib.php';
membership_session_start();
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('X-Content-Type-Options: nosniff');

function wv_page($title, $html, $status = 200) {
    http_response_code($status);
    header('Content-Type: text/html; charset=utf-8');
    echo '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' . htmlspecialchars($title) . '</title>' .
        '<body style="font:15px/1.6 system-ui,sans-serif;max-width:760px;margin:30px auto;padding:0 14px"><h2>' . htmlspecialchars($title) . '</h2>' . $html . '</body>';
    exit;
}

if (!membership_dev_unlocked()) {
    wv_page('Sign in first', '<p>Open the <a href="index.php">Membership Manager</a>, sign in, unlock <b>Admin</b>, then open this link again.</p>', 403);
}
membership_dev_touch();

$f = (string)($_GET['f'] ?? '');
if ($f !== '') {
    $name = membership_waiver_pdf_name($f);
    $path = $name !== '' ? membership_data_dir('waiver-pdfs') . '/' . $name : '';
    if ($path === '' || !is_file($path)) wv_page('PDF not found', '<p>That PDF was not uploaded to the website (only PDFs from runs after this feature was added are).</p>', 404);
    header('Content-Type: application/pdf');
    header('Content-Disposition: inline; filename="' . str_replace('"', '', $name) . '"');
    header('Content-Length: ' . filesize($path));
    readfile($path);
    exit;
}

$id = (string)($_GET['e'] ?? '');
foreach (membership_waiver_read()['history'] as $h) {
    foreach ($h['emailList'] ?? [] as $e) {
        if ($id === '' || membership_waiver_email_id($e) !== $id) continue;
        $h2 = function ($t) { return htmlspecialchars((string)$t, ENT_QUOTES); };
        $html = '<p><b>Date:</b> ' . $h2($e['date'] ?? '') . '<br><b>From:</b> ' . $h2($e['from'] ?? '') . '<br><b>Subject:</b> ' . $h2($e['subject'] ?? '') . '</p>';
        $links = '';
        foreach ($e['files'] ?? [] as $pf) $links .= '<li><a href="?f=' . rawurlencode($pf) . '">' . $h2($pf) . '</a></li>';
        $html .= '<p><b>PDFs:</b></p>' . ($links !== '' ? '<ul>' . $links . '</ul>' : '<p>none recorded</p>');
        $html .= '<pre style="white-space:pre-wrap;background:#f6f7f9;border:1px solid #e3e6ea;border-radius:7px;padding:12px">' . $h2($e['body'] ?? '') . '</pre>';
        wv_page('Waiver email', $html);
    }
}
wv_page('Email not found', '<p>That email is no longer in the job history.</p>', 404);
