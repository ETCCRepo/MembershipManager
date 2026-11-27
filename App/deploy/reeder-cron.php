<?php
// Run by the hosting control panel's Cron Jobs (once a day), never from a browser:
//   /usr/bin/php /full/path/to/reeder-cron.php
// (Admin -> Reeder Rewards shows the exact command with this server's path.) If the monthly send is switched on and today
// is on or after the chosen day, it emails Reeder the changes Reeder has not been told about, once per month. It does
// nothing on the other days, so it is safe to run daily. No sign-in is needed: it is not reachable over the web.
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
@include __DIR__ . '/secrets.php';
require __DIR__ . '/lib.php';
require __DIR__ . '/mailer.php';

membership_reeder_run_schedule();
$set = membership_reeder_settings();
$last = $set['lastScheduledRun'];
echo date('c') . ' schedule day ' . ($set['scheduleDay'] ?: 'off') . '; last run: ' .
    ($last && !empty($last['at']) ? $last['at'] . ' sent ' . (int)$last['sent'] . ($last['error'] ? ' error: ' . $last['error'] : '') : 'never') . "\n";
