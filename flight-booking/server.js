// Flight search + booking requests. No npm packages needed (Node 20.6+).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
const KEY = process.env.AMADEUS_API_KEY || '';
const GATEWAY = (process.env.AMADEUS_GATEWAY_URL || 'https://api.amadeus.com').replace(/\/$/, '');
const CURRENCY = process.env.CURRENCY || 'USD';
const AGENCY = process.env.AGENCY_NAME || 'My Travel Agency';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'bookings.json');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString('hex');
const IP_HEADER = (process.env.CLIENT_IP_HEADER || '').toLowerCase();
if (ADMIN_PASSWORD.length < 12) {
  console.error('ADMIN_PASSWORD must be at least 12 characters.');
  process.exit(1);
}
const STATUSES = ['new', 'contacted', 'confirmed', 'cancelled'];
const OFFER_TTL = 30 * 60 * 1000;

fs.mkdirSync(DATA_DIR, { recursive: true });
let bookings = fs.existsSync(DATA_FILE) ? JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) : [];
function save(next) {
  fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(DATA_FILE + '.tmp', DATA_FILE);
  bookings = next;
}

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg) => { throw new HttpError(400, msg); };

// ---------- Amadeus ----------
async function amadeus(pathAndQuery) {
  let res;
  try {
    res = await fetch(GATEWAY + pathAndQuery, { headers: { 'X-API-Key': KEY }, signal: AbortSignal.timeout(45000) });
  } catch (e) {
    console.error('Amadeus unreachable:', e.message);
    throw new HttpError(502, 'Flight service could not be reached. Please try again.');
  }
  if (!res.ok) {
    console.error('Amadeus', res.status, (await res.text()).slice(0, 500));
    throw new HttpError(502, res.status === 429 ? 'Too many searches right now. Please try again in a minute.' : 'Flight service returned an error. Please try again.');
  }
  return res.json();
}

const names = new Map();
async function airlineNames(codes) {
  const missing = [...new Set(codes)].filter((c) => /^[A-Z0-9]{2}$/.test(c) && !names.has(c));
  if (missing.length) {
    try {
      const r = await amadeus('/v1/reference-data/airlines?airlineCodes=' + missing.join(','));
      for (const a of r.data) if (a.iataCode && a.businessName !== 'UNDEFINED') names.set(a.iataCode, a.businessName);
    } catch { /* show codes when names are unavailable */ }
  }
}

const SAMPLE_PLACES = [
  ['KTM', 'Kathmandu', 'Nepal'], ['PKR', 'Pokhara', 'Nepal'], ['BWA', 'Bhairahawa', 'Nepal'], ['DEL', 'Delhi', 'India'],
  ['BOM', 'Mumbai', 'India'], ['DOH', 'Doha', 'Qatar'], ['DXB', 'Dubai', 'UAE'], ['AUH', 'Abu Dhabi', 'UAE'],
  ['KUL', 'Kuala Lumpur', 'Malaysia'], ['BKK', 'Bangkok', 'Thailand'], ['SIN', 'Singapore', 'Singapore'],
  ['ICN', 'Seoul Incheon', 'South Korea'], ['NRT', 'Tokyo Narita', 'Japan'], ['KWI', 'Kuwait', 'Kuwait'],
  ['RUH', 'Riyadh', 'Saudi Arabia'], ['LHR', 'London Heathrow', 'United Kingdom'], ['SYD', 'Sydney', 'Australia'],
  ['JFK', 'New York JFK', 'United States'],
].map(([code, name, country]) => ({ id: 'A' + code, code, name, country, type: 'AIRPORT' }));

async function locations(q) {
  const kw = q.split(',')[0].normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 '"()/:.-]/g, ' ').trim().slice(0, 30);
  if (kw.length < 2) return [];
  if (!KEY) {
    const k = kw.toLowerCase();
    return SAMPLE_PLACES.filter((p) => p.code.toLowerCase().startsWith(k) || p.name.toLowerCase().split(' ').some((w) => w.startsWith(k)) || p.name.toLowerCase().startsWith(k));
  }
  const r = await amadeus('/v1/reference-data/locations?subType=AIRPORT,CITY&view=LIGHT&page%5Blimit%5D=8&keyword=' + encodeURIComponent(kw));
  return r.data.map((d) => ({ id: d.id, code: d.iataCode, name: d.detailedName || d.name, country: d.address?.countryName || '', type: d.subType }));
}

const today = () => new Date().toISOString().slice(0, 10);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);

function sampleOffers(s) {
  const mins = (n) => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
  const rows = [['Sample Air One', 'S1', 9, 275, 410], ['Sample Air Two', 'S2', 14, 310, 345], ['Sample Air Three', 'S3', 7, 290, 298]];
  return rows.map(([name, code, hour, dur, price]) => ({
    airline: name, price: price * s.legs.length * (s.adults + s.children) + 40 * s.infants, currency: CURRENCY, deepLink: null,
    bounds: s.legs.map((l) => ({
      duration: mins(dur),
      flights: [{ airline: name, number: code + ' 10' + hour, from: l.from, to: l.to, departs: `${l.date}T${mins(hour * 60)}`, arrives: `${l.date}T${mins(hour * 60 + dur)}`, cabin: s.cabin }],
    })),
  }));
}

function parseSearch(p) {
  const place = (k) => {
    const v = (p.get(k) || '').toUpperCase();
    if (!/^[A-Z]{3}$/.test(v)) bad('Please choose From and To from the list.');
    return v;
  };
  const from = place('from'), to = place('to');
  if (from === to) bad('From and To must be different.');
  const depart = p.get('depart') || '', ret = p.get('return') || '';
  if (!isDate(depart) || depart < today()) bad('Please choose a departure date from today onwards.');
  if (ret && (!isDate(ret) || ret < depart)) bad('Return date must be on or after departure.');
  const count = (k, d) => {
    const v = p.get(k) ?? d;
    if (!/^\d$/.test(v)) bad('Invalid passenger count.');
    return Number(v);
  };
  const adults = count('adults', '1'), children = count('children', '0'), infants = count('infants', '0');
  if (adults < 1 || adults + children > 9 || infants > adults) bad('Need at least 1 adult, at most 9 seats, and no more infants than adults.');
  const cabin = p.get('cabin') || 'ECONOMY';
  if (!['ECONOMY', 'PREMIUM_ECONOMY', 'BUSINESS', 'FIRST'].includes(cabin)) bad('Invalid cabin.');
  const legs = [{ from, to, date: depart }];
  if (ret) legs.push({ from: to, to: from, date: ret });
  return { legs, adults, children, infants, cabin, fromAirport: p.get('fromType') === 'AIRPORT', toAirport: p.get('toType') === 'AIRPORT' };
}

const offers = new Map(); // offer id -> { offer, search, at }; the server keeps prices, the browser cannot change them
async function search(params) {
  const s = parseSearch(params);
  let list;
  if (!KEY) list = sampleOffers(s);
  else {
    const o = s.legs[0].from + (s.fromAirport ? '+' : ''), d = s.legs[0].to + (s.toAirport ? '+' : '');
    const rt = s.legs.length === 2;
    const q = new URLSearchParams({
      origins: rt ? `${o},${d}` : o, destinations: rt ? `${d},${o}` : d, dates: s.legs.map((l) => l.date).join(','),
      locale: 'en-GB', flow: 'NETWORK', adults: s.adults, children: s.children, infants: s.infants,
      travel_class: s.cabin, currency: CURRENCY, number_of_results: 20,
    });
    const r = await amadeus('/api/v3/search/?' + q);
    const results = r.results || [];
    await airlineNames(results.flatMap((x) => [x.merchant, ...x.bounds.flatMap((b) => b.flights.map((f) => f.marketing_airline))]));
    const nm = (c) => names.get(c) || c;
    list = results.map((x) => ({
      airline: r.meta?.carriers?.[x.merchant]?.name || nm(x.merchant),
      price: x.fare.itinerary_price.total_fare, currency: x.fare.currency,
      deepLink: /^https:\/\//.test(x.deep_link || '') ? x.deep_link : null,
      bounds: x.bounds.map((b) => ({
        duration: b.duration,
        // Times are local to each airport: keep the text, never convert.
        flights: b.flights.map((f) => ({
          airline: nm(f.marketing_airline), number: `${f.marketing_airline} ${f.flight_number}`, from: f.origin.airport, to: f.destination.airport,
          departs: f.departs_at.slice(0, 16), arrives: f.arrives_at.slice(0, 16), cabin: f.booking_infos?.[0]?.travel_class || '',
        })),
      })),
    }));
  }
  list.sort((a, b) => a.price - b.price);
  list = list.slice(0, 60);
  const now = Date.now();
  for (const [id, v] of offers) if (now - v.at > OFFER_TTL) offers.delete(id);
  while (offers.size > 20000) offers.delete(offers.keys().next().value);
  const { adults, children, infants } = s;
  return list.map((offer) => {
    const id = crypto.randomUUID();
    offers.set(id, { offer, pax: { adults, children, infants }, at: now });
    const { deepLink, ...pub } = offer;
    return { id, ...pub };
  });
}

// ---------- Bookings ----------
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const digits = (v) => text(v, 30).replace(/\D/g, '');

function createBooking(b) {
  const held = offers.get(b.offerId);
  if (!held || Date.now() - held.at > OFFER_TTL) throw new HttpError(410, 'This price has expired. Please search again.');
  const name = text(b.name, 80), phone = text(b.phone, 30), email = text(b.email, 120);
  if (!name) bad('Contact name is required.');
  if (digits(phone).length < 7) bad('A valid phone number is required.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad('Email address looks wrong.');
  const { adults, children, infants } = held.pax;
  const types = [...Array(adults).fill('Adult'), ...Array(children).fill('Child'), ...Array(infants).fill('Infant')];
  if (!Array.isArray(b.passengers) || b.passengers.length !== types.length) bad('Please enter every passenger.');
  const passengers = types.map((type, i) => {
    const first = text(b.passengers[i]?.first, 60), last = text(b.passengers[i]?.last, 60);
    if (!first || !last) bad(`Passenger ${i + 1}: first and last name are required.`);
    return { type, first, last };
  });
  const booking = {
    ref: 'BK' + crypto.randomBytes(4).toString('hex').toUpperCase(), status: 'new', createdAt: new Date().toISOString(),
    sample: !KEY, name, phone, email, note: text(b.note, 500), passengers, offer: held.offer, agencyNote: '',
  };
  save([booking, ...bookings]);
  return { ref: booking.ref };
}

function lookup(b) {
  const ref = text(b.ref, 20).toUpperCase(), phone = digits(b.phone);
  const x = bookings.find((k) => k.ref === ref);
  if (!x || phone.length < 7 || digits(x.phone).slice(-7) !== phone.slice(-7)) throw new HttpError(404, 'No booking found with that reference and phone number.');
  const { deepLink, ...offer } = x.offer;
  return { ref: x.ref, status: x.status, agencyNote: x.agencyNote, passengers: x.passengers, offer, sample: x.sample };
}

function updateBooking(b) {
  if (!STATUSES.includes(b.status)) bad('Invalid status.');
  if (!bookings.some((x) => x.ref === b.ref)) throw new HttpError(404, 'Booking not found.');
  save(bookings.map((x) => (x.ref === b.ref ? { ...x, status: b.status, agencyNote: text(b.agencyNote, 500) } : x)));
  return { ok: true };
}

// ---------- HTTP ----------
const hash = (s) => crypto.createHash('sha256').update(s).digest();
function isAdmin(req) {
  const [scheme, val] = (req.headers.authorization || '').split(' ');
  if (scheme !== 'Basic' || !val) return false;
  const cred = Buffer.from(val, 'base64').toString();
  return crypto.timingSafeEqual(hash(cred.slice(cred.indexOf(':') + 1)), hash(ADMIN_PASSWORD));
}

const hits = new Map();
setInterval(() => hits.clear(), 60000).unref();
function limit(req, kind, max) {
  // Set CLIENT_IP_HEADER only to a header the host overwrites, so visitors cannot fake it.
  const ip = (IP_HEADER && req.headers[IP_HEADER]) || req.socket.remoteAddress;
  const k = kind + ip, n = (hits.get(k) || 0) + 1;
  hits.set(k, n);
  if (n > max) throw new HttpError(429, 'Too many requests. Please wait a minute.');
}

async function body(req) {
  // Requiring JSON stops other websites from submitting forms with the admin's login.
  if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'JSON required.');
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 50000) throw new HttpError(413, 'Too large.'); chunks.push(c); }
  let v;
  try { v = JSON.parse(Buffer.concat(chunks)); } catch { bad('Invalid JSON.'); }
  if (!v || typeof v !== 'object') bad('Invalid JSON.');
  return v;
}

const FILES = { '/': ['index.html', 'text/html'], '/admin': ['admin.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/admin.js': ['admin.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'");
  const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
  try {
    const url = new URL(req.url, 'http://localhost');
    const route = `${req.method} ${url.pathname}`;
    if (url.pathname === '/admin' || url.pathname.startsWith('/api/admin/')) {
      if (!isAdmin(req)) {
        if (req.headers.authorization) limit(req, 'login', 10);
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Agency admin"' });
        return res.end('Login required');
      }
    }
    if (req.method === 'GET' && Object.hasOwn(FILES, url.pathname)) {
      const [f, type] = FILES[url.pathname];
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(__dirname, 'public', f)));
    }
    switch (route) {
      case 'GET /api/config': return send(200, { agency: AGENCY, sample: !KEY });
      case 'GET /api/locations': limit(req, 'loc', 120); return send(200, await locations(url.searchParams.get('q') || ''));
      case 'GET /api/search': limit(req, 'search', 15); return send(200, await search(url.searchParams));
      case 'POST /api/bookings': limit(req, 'book', 5); return send(201, createBooking(await body(req)));
      case 'POST /api/lookup': limit(req, 'lookup', 10); return send(200, lookup(await body(req)));
      case 'GET /api/admin/bookings': return send(200, bookings);
      case 'POST /api/admin/update': return send(200, updateBooking(await body(req)));
      default: return send(404, { error: 'Not found' });
    }
  } catch (e) {
    if (!e.status) console.error(e);
    send(e.status || 500, { error: e.status ? e.message : 'Something went wrong. Please try again.' });
  }
});
server.listen(PORT, () => {
  console.log(`http://localhost:${PORT}  (${KEY ? 'LIVE Amadeus data' : 'SAMPLE data, no AMADEUS_API_KEY'})`);
  if (!process.env.ADMIN_PASSWORD) console.log(`Admin: /admin  temporary password: ${ADMIN_PASSWORD}`);
});
