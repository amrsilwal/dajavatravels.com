# Flight booking requests

Passengers search flights and send a booking request. The agency handles it at `/admin` (any username, password from `.env`).
No ticket is issued and no seat is held by this app.

1. Install Node.js 22.
2. Copy `.env.example` to `.env` and set `ADMIN_PASSWORD` (12+ characters) and `AGENCY_NAME`.
3. Run `node --env-file=.env server.js` and open http://localhost:3000

Without `AMADEUS_API_KEY` the site shows sample flights. Put the key in `.env` for live flights.
Bookings are saved in `data/bookings.json`; back it up and use a host with a permanent disk.

## Put it online (Render)

`render.yaml` describes the server: Singapore, HTTPS, and a disk for bookings. This is a paid plan; the free plan cannot keep bookings.

1. In Render choose New > Blueprint and select this GitHub repository, branch `flight-booking`, Blueprint path `flight-booking/render.yaml`.
2. Enter `AMADEUS_API_KEY`, `ADMIN_PASSWORD` (12+ characters) and `AGENCY_NAME` when asked.
3. Open the address Render gives you. The admin page is at `/admin`.

On another host, use HTTPS and set `CLIENT_IP_HEADER` to the header that host overwrites with the visitor's IP.
