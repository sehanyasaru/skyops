// Draws the site map as SVG from the server's state: grid, zones, work sites, base, drones and their routes.
// Shared by the pilot's console and the safety officer's desk. Values from the server are escaped before use.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function drawMap(svg, state, { plan } = {}) {
  const { grid, zones, sites, base, drones = [] } = state;
  const lines = [];
  for (let x = 0; x <= grid.width; x += 200) lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${grid.height}"/>`);
  for (let y = 0; y <= grid.height; y += 200) lines.push(`<line x1="0" y1="${y}" x2="${grid.width}" y2="${y}"/>`);

  const zoneMarks = zones.map((z) => `
    <g class="zone ${esc(z.kind)}">
      <circle cx="${z.x}" cy="${z.y}" r="${z.r}"/>
      <text x="${z.x}" y="${z.y - 8}">${esc(z.name)}</text>
      <text class="small" x="${z.x}" y="${z.y + 26}">${esc(z.id)} · ${z.kind === 'prohibited' ? 'closed' : 'officer only'}</text>
    </g>`).join('');

  const siteMarks = sites.map((s) => `
    <g class="site"><rect x="${s.x - 14}" y="${s.y - 14}" width="28" height="28" rx="4"/>
    <text x="${s.x + 24}" y="${s.y + 8}">${esc(s.name)}</text></g>`).join('');

  const routes = drones.filter((d) => d.route?.length).map((d) => `<polyline class="route" points="${[d.position, ...d.route].map((p) => `${Number(p.x)},${Number(p.y)}`).join(' ')}"/>`);

  const planMark = plan ? `<polyline class="plan" points="${[base, ...plan, base].map((p) => `${Number(p.x)},${Number(p.y)}`).join(' ')}"/>` +
    plan.map((p, i) => `<g class="wp"><circle cx="${Number(p.x)}" cy="${Number(p.y)}" r="16"/><text x="${Number(p.x)}" y="${Number(p.y) + 6}">${i + 1}</text></g>`).join('') : '';

  // Drones parked at base fan out so each label reads.
  let parked = 0;
  const droneMarks = drones.map((d) => {
    const atBase = d.position.x === base.x && d.position.y === base.y && d.status !== 'flying' && d.status !== 'returning';
    const x = atBase ? base.x + 80 : d.position.x;
    const y = atBase ? base.y + 90 + (parked++) * 70 : d.position.y;
    return `<g class="drone ${esc(d.status.replace(/\s+/g, '-'))}" transform="translate(${x} ${y})">
      <circle r="20"/><path d="M-30 -30 L30 30 M30 -30 L-30 30"/>
      <text x="34" y="7">${esc(d.id)}${atBase ? '' : ` · ${Math.round(d.altitude_m)} m`}</text></g>`;
  }).join('');

  svg.setAttribute('viewBox', `-20 -20 ${grid.width + 40} ${grid.height + 40}`);
  svg.innerHTML = `
    <rect class="ground" x="0" y="0" width="${grid.width}" height="${grid.height}" rx="12"/>
    <g class="grid">${lines.join('')}</g>
    ${zoneMarks}${siteMarks}${routes.join('')}${planMark}
    <g class="base"><polygon points="${base.x},${base.y - 34} ${base.x + 34},${base.y + 26} ${base.x - 34},${base.y + 26}"/>
    <text x="${base.x}" y="${base.y + 66}">Base</text></g>
    ${droneMarks}`;
}

export { esc };
