const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...kids) { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; }
const p = (t) => el('div', { textContent: t });
async function load() {
  const r = await fetch('api.php?r=admin-bookings'); if (!r.ok) { $('msg').textContent = 'Could not load bookings.'; return; }
  const list = await r.json();
  $('msg').textContent = list.length ? `${list.length} bookings, newest first` : 'No booking requests yet.';
  $('list').replaceChildren(...list.map((b) => {
    const st = el('select', {}, ...['new', 'contacted', 'confirmed', 'cancelled'].map((s) => el('option', { value: s, textContent: s, selected: s === b.status })));
    const note = el('input', { value: b.agencyNote, maxLength: 500 }), out = el('span', { role: 'status' }), btn = el('button', { textContent: 'Save' });
    btn.onclick = async () => {
      const r = await fetch('api.php?r=admin-update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: b.ref, status: st.value, agencyNote: note.value }) });
      out.textContent = r.ok ? ' Saved' : ' Not saved, try again';
    };
    const link = b.offer.deepLink ? el('a', { href: b.offer.deepLink, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open on airline site' }) : '';
    return el('article', { className: 'card' }, el('h2', { textContent: `${b.ref}${b.sample ? ' (sample data)' : ''}` }),
      p(`${b.name} · ${b.phone}${b.email ? ' · ' + b.email : ''}`), p('Requested ' + new Date(b.createdAt).toLocaleString()),
      p('Passengers: ' + b.passengers.map((x) => `${x.first} ${x.last} (${x.type})`).join(', ')),
      ...b.offer.bounds.flatMap((x) => x.flights.map((f) => p(`${f.number}: ${f.from} ${f.departs.replace('T', ' ')} → ${f.to} ${f.arrives.replace('T', ' ')}`))),
      p(`${b.offer.airline} · ${b.offer.currency} ${b.offer.price}`), b.note ? p('Note: ' + b.note) : '', link,
      el('div', { className: 'grid actions' }, el('label', { textContent: 'Status' }, st), el('label', { textContent: 'Message shown to passenger' }, note)), el('div', { className: 'actions' }, btn, out));
  }));
}
load();
