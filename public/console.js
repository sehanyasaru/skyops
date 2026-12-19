import { drawMap, esc } from '/map.js';
import { APPROVAL_POLICY } from '/policy.js';

const $ = (id) => document.getElementById(id);

// The element takes the policy over when its script defines it, so it may be set first.
document.querySelector('aiconnect-chat').approval = APPROVAL_POLICY;

function render(state) {
  drawMap($('map'), state);
  const w = state.weather;
  $('wind').innerHTML = `Wind <b>${esc(w.wind_kmh)} km/h</b> · limit ${esc(w.limit_kmh)}`;
  const chain = state.audit.chain;
  $('chain').className = `pill ${chain.ok ? 'good' : 'bad'}`;
  $('chain').innerHTML = chain.ok ? `Audit chain <b>verified</b> · ${esc(chain.count)} entries` : `Audit chain <b>broken at #${esc(chain.broken_at)}</b>`;
  $('waiting').innerHTML = `Officer queue <b>${esc(state.waiting)}</b>`;
  $('drones').innerHTML = state.drones.map((d) => `
    <div class="drone-row"><b>${esc(d.id)}</b>
      <div><small>${esc(d.status)}${d.mission ? ` · ${esc(d.mission.id)}` : ''} · ${esc(d.model)}</small>
      <div class="bar"><i class="${d.battery_pct < 30 ? 'low' : ''}" style="width:${Math.max(0, Math.min(100, Number(d.battery_pct)))}%"></i></div></div>
      <span>${esc(Math.round(d.battery_pct))}%</span></div>`).join('');
  $('audit').innerHTML = state.audit.entries.map((e) => `
    <li class="${/refused|rejected|failed/.test(e.action) ? 'refused' : /launched|approved|accepted/.test(e.action) ? 'ok' : ''}">
      <b>#${esc(e.seq)} ${esc(e.action)}</b> <small>${esc(e.time.slice(11, 19))} · ${esc(e.actor.slice(0, 16))}</small><br>
      <small>${esc(JSON.stringify(e.detail)).slice(0, 220)}</small></li>`).join('');
}

async function refresh() {
  try {
    const response = await fetch('/api/state');
    if (response.ok) render(await response.json());
  } catch { /* the server restarts; try again next tick */ }
}

async function demo() {
  try {
    const response = await fetch('/api/demo');
    if (!response.ok) return;
    const d = await response.json();
    $('demo').hidden = false;
    $('code').textContent = d.pilot_code;
    $('codeLeft').textContent = `New code in ${d.seconds_left} s`;
  } catch { /* hidden */ }
}

refresh();
demo();
setInterval(refresh, 1000);
setInterval(demo, 1000);
