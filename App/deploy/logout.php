<?php
// Destroys the PHP session and returns to the login screen — used by the
// hamburger menu's "Logout" item (App/src/app.js). Also clears the remembered-browser
// access cookie (lib.php), so logging out doesn't get silently undone by it on the next visit.
require __DIR__ . '/lib.php';
session_start();
session_unset();
session_destroy();
membership_access_cookie_clear();
header('Location: index.php');
exit;
