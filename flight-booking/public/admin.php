<?php
require __DIR__ . '/../private/lib.php';
header('Cache-Control: no-store');
header("Content-Security-Policy: default-src 'self'; frame-ancestors 'none'");
admin_session();
$error = strlen(config('admin_password')) < 12 ? 'Set admin_password (12+ characters) in private/config.php first.' : '';
if ($_SERVER['REQUEST_METHOD'] === 'POST' && $error === '') {
    try {
        limit('login', 8);
        if (isset($_POST['logout'])) {
            $_SESSION = [];
        } elseif (hash_equals(config('admin_password'), param($_POST, 'password'))) {
            session_regenerate_id(true);
            $_SESSION['admin'] = admin_mark();
        } else {
            $error = 'Wrong password.';
        }
    } catch (HttpError $e) {
        $error = $e->getMessage();
    }
    if ($error === '') { header('Location: admin.php', true, 303); exit; }
}
?>
<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Bookings admin</title><link rel="stylesheet" href="style.css"></head><body>
<header><div class="wrap"><strong>Booking requests</strong><a href="./">Passenger site</a></div></header><main class="wrap">
<?php if (is_admin()): ?>
<form method="post"><button class="plain" name="logout" value="1">Log out</button></form><p id="msg" role="status"></p><div id="list"></div><script src="admin.js"></script>
<?php else: ?>
<form method="post" class="card"><h1>Log in</h1><label>Password<input type="password" name="password" autocomplete="current-password" required></label><p class="err" role="alert"><?= htmlspecialchars($error) ?></p><button>Log in</button></form>
<?php endif ?>
</main></body></html>
