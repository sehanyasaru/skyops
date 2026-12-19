import { drawMap, esc } from '/map.js';

const $ = (id) => document.getElementById(id);
let state = null;
const notes = {}; // what the officer typed, kept across refreshes

async function api(path, body) {
  const response = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error ?? 'Request failed.'), { status: response.status });
  return data;
}

function renderRequests(officer, requests) {
  $('login').hidden = true;
  $('queue').hidden = false;
  $('who').textContent = `Signed in as ${officer}`;
  if (!requests.length) {
    $('queue').innerHTML = '<div class="panel empty">No flights wait for authorisation. Requests from the pilots\' agent appear here.</div>';
    return;
  }
  const open = document.activeElement?.id;
  $('queue').innerHTML = requests.map((r) => `
    <article class="panel req" data-id="${esc(r.id)}">
      <div>
        <h2>${esc(r.drone)} through ${r.zones.map(esc).join(', ')}</h2>
        <dl>
          <dt>Purpose</dt><dd>${esc(r.purpose)}</dd>
          <dt>Justification</dt><dd>${esc(r.justification)}</dd>
          <dt>Zones</dt><dd class="zones">${r.zones.map((z) => `<span>${esc(z)}</span>`).join('')}</dd>
          <dt>Altitude</dt><dd>${esc(r.altitude_m)} m</dd>
          <dt>Route</dt><dd>${esc(r.preview.distance_km)} km · about ${esc(r.preview.est_minutes)} min · ${esc(r.preview.battery_needed_pct)}% battery with reserve</dd>
          <dt>Server check</dt><dd>${r.preview.ok ? 'Passes every rule once these zones open' : esc(r.preview.violations.join(' '))}</dd>
          <dt>Pilot</dt><dd>${esc(r.pilot)} · confirmed with their code</dd>
          <dt>Expires</dt><dd>${esc(new Date(r.expires).toLocaleTimeString())}</dd>
        </dl>
        <label for="note-${esc(r.id)}">Note for the log</label>
        <textarea id="note-${esc(r.id)}">${esc(notes[r.id] ?? '')}</textarea>
        <div class="actions">
          <button data-decide="approve">Approve and launch</button>
          <button class="refuse" data-decide="refuse">Refuse</button>
          <span class="err"></span>
        </div>
      </div>
      <svg role="img" aria-label="Planned route"></svg>
    </article>`).join('');
  for (const article of $('queue').querySelectorAll('article')) {
    const r = requests.find((x) => x.id === article.dataset.id);
    if (state) drawMap(article.querySelector('svg'), { ...state, drones: [] }, { plan: r.waypoints });
  }
  if (open) document.getElementById(open)?.focus();
}

async function refresh() {
  if (document.activeElement?.tagName === 'TEXTAREA') return; // do not redraw under the officer's typing
  try {
    state = await api('/api/state');
    const { officer, requests } = await api('/api/officer/requests');
    renderRequests(officer, requests);
  } catch (error) {
    if (error.status === 401) {
      $('login').hidden = false;
      $('queue').hidden = true;
    }
  }
}

$('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/api/officer/login', { pin: $('pin').value });
    $('pin').value = '';
    refresh();
  } catch (error) {
    $('loginErr').textContent = error.message;
  }
});

$('queue').addEventListener('input', (event) => {
  const id = event.target.closest('article')?.dataset.id;
  if (id) notes[id] = event.target.value;
});

$('queue').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-decide]');
  if (!button) return;
  const article = button.closest('article');
  button.disabled = true;
  try {
    await api('/api/officer/decide', { id: article.dataset.id, decision: button.dataset.decide, note: notes[article.dataset.id] ?? '' });
    delete notes[article.dataset.id];
    refresh();
  } catch (error) {
    article.querySelector('.err').textContent = error.message;
    button.disabled = false;
  }
});

api('/api/demo').then((d) => {
  $('pinHint').hidden = false;
  $('pinHint').textContent = `Demo PIN: ${d.officer_pin}. Hidden when the server runs with DEMO=0.`;
}).catch(() => {});

refresh();
setInterval(refresh, 2000);
