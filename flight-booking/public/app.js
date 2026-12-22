const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...kids) { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; }
async function api(url, data) {
  const r = await fetch(url, data && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
}
const when = (s) => s.replace('T', ' ');
const money = (o) => `${o.currency} ${Number(o.price).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
function describe(o) {
  return el('div', {}, el('strong', { textContent: o.airline }), ...o.bounds.map((b) => {
    const stops = b.flights.length - 1;
    return el('div', { className: 'leg' }, el('div', { className: 'mute', textContent: `Total ${b.duration} · ${stops ? stops + ' stop' + (stops > 1 ? 's' : '') : 'Non-stop'}` }),
      ...b.flights.map((f) => el('div', { textContent: `${f.from} ${when(f.departs)} → ${f.to} ${when(f.arrives)} · ${f.number} · ${f.airline} · ${f.cabin.replace('_', ' ').toLowerCase()}` })));
  }));
}
const show = (id) => { for (const s of ['s-search', 's-book', 's-done']) $(s).hidden = s !== id; scrollTo(0, 0); };

api('api.php?r=config').then((c) => { $('agency').textContent = document.title = c.agency; $('sample').hidden = !c.sample; });

const form = $('search'), picked = {};
for (const k of ['from', 'to']) {
  const input = form[k], label = input.parentElement; let timer, menu, seq = 0;
  const close = () => { menu?.remove(); menu = null; };
  input.addEventListener('input', () => {
    delete picked[k]; clearTimeout(timer); const n = ++seq;
    timer = setTimeout(async () => {
      let list = [];
      try { list = await api('api.php?r=locations&q=' + encodeURIComponent(input.value.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))); } catch (e) { $('msg').textContent = e.message; }
      if (n !== seq) return;
      close(); if (!list.length) return;
      menu = el('div', { className: 'menu' }, ...list.map((p) => {
        const b = el('button', { type: 'button', textContent: `${p.name} (${p.code}) · ${p.type === 'CITY' ? 'all airports' : 'airport'}` });
        b.onclick = (ev) => { ev.preventDefault(); picked[k] = p; input.value = `${p.name} (${p.code})`; close(); input.focus(); };
        return b;
      }));
      label.append(menu);
    }, 250);
  });
  label.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  label.addEventListener('focusout', (e) => { if (!label.contains(e.relatedTarget)) setTimeout(close, 150); });
}
const now = new Date(); form.depart.min = form.return.min = new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
form.depart.onchange = () => { form.return.min = form.depart.value; };

let counts;
form.onsubmit = async (e) => {
  e.preventDefault(); $('results').replaceChildren();
  if (!picked.from || !picked.to) { $('msg').textContent = 'Please choose From and To from the list.'; return; }
  const q = new URLSearchParams(new FormData(form));
  for (const k of ['from', 'to']) { q.set(k, picked[k].code); q.set(k + 'Type', picked[k].type); }
  const c = { Adult: +form.adults.value, Child: +form.children.value, Infant: +form.infants.value };
  const btn = form.querySelector('.actions button'); btn.disabled = true; $('msg').textContent = 'Searching flights…';
  try {
    const list = await api('api.php?r=search&' + q); counts = c;
    $('msg').textContent = list.length ? `${list.length} options, cheapest first. Price is for all passengers. Times are local.` : 'No flights found. Try another date.';
    $('results').replaceChildren(...list.map((o) => {
      const b = el('button', { type: 'button', textContent: 'Choose' }); b.onclick = () => choose(o);
      return el('article', { className: 'card offer' }, describe(o), el('div', {}, el('div', { className: 'price', textContent: money(o) }), b));
    }));
  } catch (err) { $('msg').textContent = err.message; }
  btn.disabled = false;
};

let offer;
function choose(o) {
  offer = o; $('bmsg').textContent = '';
  $('chosen').replaceChildren(describe(o), el('div', { className: 'price', textContent: money(o) }));
  let n = 0;
  $('pax').replaceChildren(...Object.entries(counts).flatMap(([type, c]) => Array.from({ length: c }, () => {
    n++; const f = (cls, t) => el('label', { textContent: `Passenger ${n} (${type}) ${t}` }, el('input', { className: cls, maxLength: 60, required: true }));
    const row = el('div', { className: 'grid pax' }, f('first', 'first name'), f('last', 'last name')); return el('div', { className: 'actions' }, row);
  })), el('br'));
  show('s-book');
}
$('back').onclick = () => show('s-search');
$('book').onsubmit = async (e) => {
  e.preventDefault(); const f = e.target, btn = f.querySelector('button'); btn.disabled = true; $('bmsg').textContent = '';
  try {
    const passengers = [...f.querySelectorAll('.pax')].map((r) => ({ first: r.querySelector('.first').value, last: r.querySelector('.last').value }));
    const r = await api('api.php?r=booking', { offerId: offer.id, ...Object.fromEntries(new FormData(f)), passengers });
    $('ref').textContent = r.ref; show('s-done');
  } catch (err) { $('bmsg').textContent = err.message; }
  btn.disabled = false;
};
$('lookup').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const b = await api('api.php?r=lookup', Object.fromEntries(new FormData(e.target)));
    $('found').replaceChildren(el('p', {}, 'Status: ', el('span', { className: 'tag', textContent: b.status === 'new' ? 'Received, waiting for agency' : b.status })), describe(b.offer), el('p', { textContent: money(b.offer) }), b.agencyNote ? el('p', { textContent: 'Agency message: ' + b.agencyNote }) : '');
  } catch (err) { $('found').textContent = err.message; }
};
