<?php
// Shared code. Works on PHP 7.4 and newer, no extra packages.
date_default_timezone_set('Asia/Kathmandu');
ini_set('display_errors', '0');

const STATUSES = ['new', 'contacted', 'confirmed', 'cancelled'];
const OFFER_TTL = 1800;

class HttpError extends Exception {}
function fail(int $status, string $msg) { throw new HttpError($msg, $status); }

function config(string $k): string {
    static $c = null;
    if ($c === null) $c = is_file(__DIR__ . '/config.php') ? require __DIR__ . '/config.php' : [];
    $defaults = ['agency_name' => 'My Travel Agency', 'currency' => 'NPR', 'gateway' => 'https://api.amadeus.com'];
    return trim((string) ($c[$k] ?? $defaults[$k] ?? ''));
}

// ---------- File storage ----------
function data_dir(string $sub = ''): string {
    $d = (getenv('FLIGHT_DATA_DIR') ?: __DIR__ . '/data') . $sub;
    if (!is_dir($d) && !@mkdir($d, 0700, true) && !is_dir($d)) throw new RuntimeException("Cannot create $d");
    return $d;
}

// Runs $fn on the stored data under a lock. When $fn returns an array it is saved. Files start with a
// PHP exit line, so they print nothing even if someone opens them on the web by mistake.
function store(string $name, callable $fn) {
    $guard = "<?php exit; ?>\n";
    $file = data_dir() . "/$name.php";
    $lock = fopen(data_dir() . "/$name.lock", 'c');
    if (!$lock || !flock($lock, LOCK_EX)) throw new RuntimeException('Cannot lock storage');
    try {
        $data = [];
        if (is_file($file)) {
            $data = json_decode(substr((string) file_get_contents($file), strlen($guard)), true);
            if (!is_array($data)) throw new RuntimeException("Unreadable data file $name");
        }
        $next = $fn($data);
        if (is_array($next)) {
            $body = $guard . json_encode($next, JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
            if (file_put_contents("$file.tmp.php", $body) !== strlen($body) || !rename("$file.tmp.php", $file)) throw new RuntimeException('Cannot save data');
            @chmod($file, 0600);
            return $next;
        }
        return $data;
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

function limit(string $kind, int $max): void {
    $minute = intdiv(time(), 60);
    $key = $kind . '|' . ($_SERVER['REMOTE_ADDR'] ?? '');
    $all = store('limits', function ($d) use ($minute, $key) {
        if (($d['minute'] ?? 0) !== $minute) $d = ['minute' => $minute, 'hits' => []];
        $d['hits'][$key] = ($d['hits'][$key] ?? 0) + 1;
        return $d;
    });
    if ($all['hits'][$key] > $max) fail(429, 'Too many requests. Please wait a minute.');
}

// ---------- Amadeus ----------
function amadeus(string $pathAndQuery): array {
    $ch = curl_init(config('gateway') . $pathAndQuery);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true, CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_TIMEOUT => 40, CURLOPT_ENCODING => '',
        CURLOPT_HTTPHEADER => ['X-API-Key: ' . config('amadeus_key'), 'Accept: application/json'],
    ]);
    $body = curl_exec($ch);
    $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    if ($body === false) {
        error_log('Amadeus unreachable: ' . curl_error($ch));
        fail(502, 'Flight service could not be reached. Please try again.');
    }
    $json = json_decode($body, true);
    if ($status !== 200 || !is_array($json)) {
        error_log("Amadeus $status " . substr($body, 0, 500));
        fail(502, $status === 429 ? 'Too many searches right now. Please try again in a minute.' : 'Flight service returned an error. Please try again.');
    }
    return $json;
}

function airline_names(array $codes): array {
    $names = store('airlines', function () {});
    $missing = array_values(array_filter(array_unique($codes), function ($c) use ($names) {
        return preg_match('/^[A-Z0-9]{2}$/', $c) && !isset($names[$c]);
    }));
    if ($missing) {
        try {
            $new = [];
            foreach (amadeus('/v1/reference-data/airlines?airlineCodes=' . implode(',', $missing))['data'] ?? [] as $a) {
                if (!empty($a['iataCode']) && $a['businessName'] !== 'UNDEFINED') $new[$a['iataCode']] = $a['businessName'];
            }
            if ($new) $names = store('airlines', function ($d) use ($new) { return $new + $d; });
        } catch (HttpError $e) { /* show codes when names are unavailable */ }
    }
    return $names;
}

function locations(string $q): array {
    $kw = substr(trim(preg_replace('~[^A-Za-z0-9 \'"()/:.-]~', ' ', explode(',', $q)[0])), 0, 30);
    if (strlen($kw) < 2) return [];
    if (config('amadeus_key') === '') {
        $places = [['KTM', 'Kathmandu'], ['PKR', 'Pokhara'], ['BWA', 'Bhairahawa'], ['DEL', 'Delhi'], ['BOM', 'Mumbai'], ['DOH', 'Doha'], ['DXB', 'Dubai'],
            ['AUH', 'Abu Dhabi'], ['KUL', 'Kuala Lumpur'], ['BKK', 'Bangkok'], ['SIN', 'Singapore'], ['ICN', 'Seoul'], ['NRT', 'Tokyo'], ['KWI', 'Kuwait'], ['LHR', 'London'], ['SYD', 'Sydney']];
        $out = [];
        foreach ($places as [$code, $name]) {
            if (stripos($code, $kw) === 0 || stripos($name, $kw) === 0) $out[] = ['code' => $code, 'name' => $name, 'type' => 'AIRPORT'];
        }
        return $out;
    }
    $r = amadeus('/v1/reference-data/locations?subType=AIRPORT,CITY&view=LIGHT&page%5Blimit%5D=8&keyword=' . rawurlencode($kw));
    return array_map(function ($d) {
        return ['code' => $d['iataCode'], 'name' => $d['detailedName'] ?? $d['name'], 'type' => $d['subType']];
    }, $r['data'] ?? []);
}

function is_date(string $s): bool {
    $d = DateTime::createFromFormat('!Y-m-d', $s);
    return $d && $d->format('Y-m-d') === $s;
}

function param(array $p, string $k, string $default = ''): string {
    return isset($p[$k]) && is_string($p[$k]) ? $p[$k] : $default;
}

function parse_search(array $p): array {
    $from = strtoupper(param($p, 'from'));
    $to = strtoupper(param($p, 'to'));
    if (!preg_match('/^[A-Z]{3}$/D', $from) || !preg_match('/^[A-Z]{3}$/D', $to)) fail(400, 'Please choose From and To from the list.');
    if ($from === $to) fail(400, 'From and To must be different.');
    $depart = param($p, 'depart');
    $ret = param($p, 'return');
    if (!is_date($depart) || $depart < date('Y-m-d')) fail(400, 'Please choose a departure date from today onwards.');
    if ($ret !== '' && (!is_date($ret) || $ret < $depart)) fail(400, 'Return date must be on or after departure.');
    $n = [];
    foreach (['adults' => '1', 'children' => '0', 'infants' => '0'] as $k => $d) {
        $v = param($p, $k, $d);
        if (!preg_match('/^\d$/D', $v)) fail(400, 'Invalid passenger count.');
        $n[$k] = (int) $v;
    }
    if ($n['adults'] < 1 || $n['adults'] + $n['children'] > 9 || $n['infants'] > $n['adults']) fail(400, 'Need at least 1 adult, at most 9 seats, and no more infants than adults.');
    $cabin = param($p, 'cabin', 'ECONOMY');
    if (!in_array($cabin, ['ECONOMY', 'PREMIUM_ECONOMY', 'BUSINESS', 'FIRST'], true)) fail(400, 'Invalid cabin.');
    $legs = [['from' => $from, 'to' => $to, 'date' => $depart]];
    if ($ret !== '') $legs[] = ['from' => $to, 'to' => $from, 'date' => $ret];
    return ['legs' => $legs, 'pax' => $n, 'cabin' => $cabin,
        'o' => $from . (param($p, 'fromType') === 'AIRPORT' ? '+' : ''), 'd' => $to . (param($p, 'toType') === 'AIRPORT' ? '+' : '')];
}

function sample_offers(array $s): array {
    $out = [];
    foreach ([['Sample Air Three', 'S3', 7, 290, 40000], ['Sample Air Two', 'S2', 14, 310, 46000]] as [$name, $code, $hour, $dur, $price]) {
        $time = function ($m) { return sprintf('%02d:%02d', intdiv($m, 60), $m % 60); };
        $out[] = ['airline' => $name, 'price' => $price * count($s['legs']) * ($s['pax']['adults'] + $s['pax']['children']) + 4000 * $s['pax']['infants'], 'currency' => config('currency'), 'deepLink' => null,
            'bounds' => array_map(function ($l) use ($name, $code, $hour, $dur, $time, $s) {
                return ['duration' => $time($dur), 'flights' => [['airline' => $name, 'number' => "$code 101", 'from' => $l['from'], 'to' => $l['to'],
                    'departs' => $l['date'] . 'T' . $time($hour * 60), 'arrives' => $l['date'] . 'T' . $time($hour * 60 + $dur), 'cabin' => $s['cabin']]]];
            }, $s['legs'])];
    }
    return $out;
}

function live_offers(array $s): array {
    $rt = count($s['legs']) === 2;
    // http_build_query sends "+" as %2B, which Amadeus needs to keep the search on that one airport.
    $r = amadeus('/api/v3/search/?' . http_build_query([
        'origins' => $rt ? $s['o'] . ',' . $s['d'] : $s['o'], 'destinations' => $rt ? $s['d'] . ',' . $s['o'] : $s['d'],
        'dates' => implode(',', array_column($s['legs'], 'date')), 'locale' => 'en-GB', 'flow' => 'NETWORK',
        'adults' => $s['pax']['adults'], 'children' => $s['pax']['children'], 'infants' => $s['pax']['infants'],
        'travel_class' => $s['cabin'], 'currency' => config('currency'), 'number_of_results' => 20,
    ]));
    $results = $r['results'] ?? [];
    $codes = [];
    foreach ($results as $x) foreach ($x['bounds'] as $b) foreach ($b['flights'] as $f) $codes[] = $f['marketing_airline'];
    $names = airline_names($codes);
    return array_map(function ($x) use ($names, $r) {
        $link = $x['deep_link'] ?? '';
        return [
            'airline' => $r['meta']['carriers'][$x['merchant']]['name'] ?? $x['merchant'],
            'price' => $x['fare']['itinerary_price']['total_fare'], 'currency' => $x['fare']['currency'],
            'deepLink' => strpos($link, 'https://') === 0 ? $link : null,
            'bounds' => array_map(function ($b) use ($names) {
                return ['duration' => $b['duration'], 'flights' => array_map(function ($f) use ($names) {
                    // Times are local to each airport: keep the text, never convert.
                    return ['airline' => $names[$f['marketing_airline']] ?? $f['marketing_airline'], 'number' => $f['marketing_airline'] . ' ' . $f['flight_number'],
                        'from' => $f['origin']['airport'], 'to' => $f['destination']['airport'],
                        'departs' => substr($f['departs_at'], 0, 16), 'arrives' => substr($f['arrives_at'], 0, 16), 'cabin' => $f['booking_infos'][0]['travel_class'] ?? ''];
                }, $b['flights'])];
            }, $x['bounds']),
        ];
    }, $results);
}

function search(array $params): array {
    $s = parse_search($params);
    $list = config('amadeus_key') === '' ? sample_offers($s) : live_offers($s);
    usort($list, function ($a, $b) { return $a['price'] <=> $b['price']; });
    $list = array_slice($list, 0, 60);
    // The server keeps each search, so the browser cannot change a price.
    $dir = data_dir('/offers');
    foreach (glob("$dir/*.json") ?: [] as $old) if (filemtime($old) < time() - OFFER_TTL) @unlink($old);
    $id = bin2hex(random_bytes(16));
    if (file_put_contents("$dir/$id.json", json_encode(['pax' => $s['pax'], 'offers' => $list], JSON_INVALID_UTF8_SUBSTITUTE)) === false) throw new RuntimeException('Cannot save search');
    $out = [];
    foreach ($list as $i => $o) { unset($o['deepLink']); $out[] = ['id' => "$id-$i"] + $o; }
    return $out;
}

// ---------- Bookings ----------
function text($v, int $max): string {
    if (!is_string($v) || !preg_match('//u', $v)) return '';
    return preg_match('/^.{0,' . $max . '}/us', trim($v), $m) ? $m[0] : '';
}
function digits($v): string { return preg_replace('/\D/', '', text($v, 30)); }

function create_booking(array $b): array {
    $held = null;
    if (preg_match('/^([0-9a-f]{32})-(\d{1,2})$/D', text($b['offerId'] ?? '', 40), $m)) {
        $file = data_dir('/offers') . "/$m[1].json";
        if (is_file($file) && filemtime($file) >= time() - OFFER_TTL) $held = json_decode((string) file_get_contents($file), true);
    }
    $offer = $held['offers'][(int) ($m[2] ?? 0)] ?? null;
    if (!$offer) fail(410, 'This price has expired. Please search again.');
    $name = text($b['name'] ?? '', 80);
    $phone = text($b['phone'] ?? '', 30);
    $email = text($b['email'] ?? '', 120);
    if ($name === '') fail(400, 'Contact name is required.');
    if (strlen(digits($phone)) < 7) fail(400, 'A valid phone number is required.');
    if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) fail(400, 'Email address looks wrong.');
    $types = array_merge(array_fill(0, $held['pax']['adults'], 'Adult'), array_fill(0, $held['pax']['children'], 'Child'), array_fill(0, $held['pax']['infants'], 'Infant'));
    $in = $b['passengers'] ?? null;
    if (!is_array($in) || count($in) !== count($types)) fail(400, 'Please enter every passenger.');
    $passengers = [];
    foreach ($types as $i => $type) {
        $first = text($in[$i]['first'] ?? '', 60);
        $last = text($in[$i]['last'] ?? '', 60);
        if ($first === '' || $last === '') fail(400, 'Passenger ' . ($i + 1) . ': first and last name are required.');
        $passengers[] = ['type' => $type, 'first' => $first, 'last' => $last];
    }
    $booking = ['ref' => 'BK' . strtoupper(bin2hex(random_bytes(4))), 'status' => 'new', 'createdAt' => date('c'), 'sample' => config('amadeus_key') === '',
        'name' => $name, 'phone' => $phone, 'email' => $email, 'note' => text($b['note'] ?? '', 500), 'passengers' => $passengers, 'offer' => $offer, 'agencyNote' => ''];
    store('bookings', function ($all) use ($booking) { array_unshift($all, $booking); return $all; });
    return ['ref' => $booking['ref']];
}

function lookup(array $b): array {
    $ref = strtoupper(text($b['ref'] ?? '', 20));
    $phone = digits($b['phone'] ?? '');
    foreach (store('bookings', function () {}) as $x) {
        if ($x['ref'] === $ref && strlen($phone) >= 7 && substr(digits($x['phone']), -7) === substr($phone, -7)) {
            unset($x['offer']['deepLink']);
            return ['ref' => $x['ref'], 'status' => $x['status'], 'agencyNote' => $x['agencyNote'], 'offer' => $x['offer']];
        }
    }
    fail(404, 'No booking found with that reference and phone number.');
}

function update_booking(array $b): array {
    $status = $b['status'] ?? '';
    if (!in_array($status, STATUSES, true)) fail(400, 'Invalid status.');
    store('bookings', function ($all) use ($b, $status) {
        foreach ($all as &$x) {
            if ($x['ref'] === ($b['ref'] ?? '')) {
                $x['status'] = $status;
                $x['agencyNote'] = text($b['agencyNote'] ?? '', 500);
                return $all;
            }
        }
        fail(404, 'Booking not found.');
    });
    return ['ok' => true];
}

// ---------- Admin login ----------
function admin_session(): void {
    session_name('flightadmin');
    session_set_cookie_params(['lifetime' => 0, 'path' => '/', 'httponly' => true, 'samesite' => 'Strict', 'secure' => !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off']);
    session_start();
}
// Changing the password in config.php signs every old login out.
function admin_mark(): string { return hash('sha256', 'admin|' . config('admin_password')); }
function is_admin(): bool { return strlen(config('admin_password')) >= 12 && hash_equals(admin_mark(), (string) ($_SESSION['admin'] ?? '')); }
