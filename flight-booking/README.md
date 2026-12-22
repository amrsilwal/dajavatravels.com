# Flight booking requests

Passengers search flights and send a booking request. The agency handles it at `admin.php`.
No ticket is issued and no seat is held by this app. Needs PHP 7.4+ with cURL (any cPanel host).

## Install on cPanel

1. Upload and extract so that you have `~/flights/public` and `~/flights/private`, outside `public_html`.
2. In `private`, copy `config.sample.php` to `config.php` and fill in the Amadeus key and admin password (12+ characters).
3. In Domains, create `flights.your-domain.com` with document root `flights/public`.
4. Turn on SSL and Force HTTPS for the subdomain.

Without an Amadeus key the site shows sample flights.
Bookings are saved in `private/data/bookings.php`; back it up, and never put `private` inside a public folder.
