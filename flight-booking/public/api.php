<?php
require __DIR__ . '/../private/lib.php';
header('Content-Type: application/json');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function body(): array {
    // Requiring JSON stops other websites from submitting forms with the admin's login.
    if (strpos($_SERVER['CONTENT_TYPE'] ?? '', 'application/json') !== 0) fail(415, 'JSON required.');
    $raw = (string) file_get_contents('php://input', false, null, 0, 50001);
    if (strlen($raw) > 50000) fail(413, 'Too large.');
    $v = json_decode($raw, true);
    if (!is_array($v)) fail(400, 'Invalid JSON.');
    return $v;
}

function route() {
    $r = param($_GET, 'r');
    if (strpos($r, 'admin-') === 0) {
        admin_session();
        if (!is_admin()) fail(401, 'Please log in again.');
    }
    switch ($_SERVER['REQUEST_METHOD'] . ' ' . $r) {
        case 'GET config': return ['agency' => config('agency_name'), 'sample' => config('amadeus_key') === ''];
        case 'GET locations': limit('loc', 120); return locations(param($_GET, 'q'));
        case 'GET search': limit('search', 15); return search($_GET);
        case 'POST booking': limit('book', 5); return create_booking(body());
        case 'POST lookup': limit('lookup', 10); return lookup(body());
        case 'GET admin-bookings': return store('bookings', function () {});
        case 'POST admin-update': return update_booking(body());
    }
    fail(404, 'Not found');
}

try {
    $out = route();
} catch (HttpError $e) {
    http_response_code($e->getCode());
    $out = ['error' => $e->getMessage()];
} catch (Throwable $e) {
    error_log((string) $e);
    http_response_code(500);
    $out = ['error' => 'Something went wrong. Please try again.'];
}
echo json_encode($out, JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
