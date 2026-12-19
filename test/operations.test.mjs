import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSkyOps, RefusedError, validate, TOOLS } from '../server/operations.mjs';
import { totpAt } from '../server/totp.mjs';

const PILOT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const OFFICER = 'officer-abc';

// A clock the tests move, so each code is fresh and nothing depends on the wall clock.
function setup() {
  let now = Date.now(); // the token library checks expiry against the real clock
  const ops = createSkyOps({ clock: () => now });
  const advance = (ms) => { now += ms; };
  const code = () => totpAt(ops.totpSecret, now).code;
  const nextCode = () => { advance(30_000); return code(); };
  return { ops, advance, code, nextCode };
}

const SCHOOL = { drone_id: 'SKY-01', waypoints: [{ x: 600, y: 300 }], altitude_m: 60, purpose: 'School roof survey' };
const VIA_HOSPITAL = {
  drone_id: 'SKY-02', waypoints: [{ x: 1050, y: 450 }, { x: 1350, y: 700 }], altitude_m: 80, purpose: 'Pipeline inspection',
  zone_ids: ['RZ-HOSPITAL'], justification: 'Leak report on the segment behind the hospital; the only line of sight is over the helipad.',
};

test('read tools answer without any approval', async () => {
  const { ops } = setup();
  const status = await ops.callTool(PILOT, 'get_fleet_status', {});
  assert.equal(status.drones.length, 5);
  const air = await ops.callTool(PILOT, 'get_airspace', {});
  assert.ok(air.zones.some((z) => z.kind === 'prohibited'));
});

test('the flight check passes a safe plan and names the right next step for each zone', async () => {
  const { ops } = setup();
  const safe = await ops.callTool(PILOT, 'check_flight_plan', { drone_id: 'SKY-01', waypoints: SCHOOL.waypoints, altitude_m: 60 });
  assert.equal(safe.ok, true);
  assert.match(safe.next_step, /launch_mission/);

  const restricted = await ops.callTool(PILOT, 'check_flight_plan', { drone_id: 'SKY-02', waypoints: VIA_HOSPITAL.waypoints, altitude_m: 80 });
  assert.equal(restricted.ok, false);
  assert.match(restricted.next_step, /request_restricted_flight/);

  const airport = await ops.callTool(PILOT, 'check_flight_plan', { drone_id: 'SKY-01', waypoints: [{ x: 1700, y: 250 }], altitude_m: 60 });
  assert.match(airport.next_step, /no approval can open it/);
});

test('a launch without an approval token is refused and logged', async () => {
  const { ops } = setup();
  await assert.rejects(ops.callTool(PILOT, 'launch_mission', SCHOOL), /needs an approval token/);
  assert.equal(ops.audit.entries.at(-1).action, 'action refused');
  assert.equal(ops.fleet.drones[0].status, 'ready');
});

test('the pilot code signs a one-time token bound to the call and the pilot', async () => {
  const { ops, code, nextCode } = setup();
  assert.throws(() => ops.verifyFactor(PILOT, { name: 'launch_mission', arguments: SCHOOL }, '000000'), RefusedError);

  const token = ops.verifyFactor(PILOT, { name: 'launch_mission', arguments: SCHOOL }, code());
  // Another pilot cannot use it, nor can it launch other arguments.
  await assert.rejects(ops.callTool(OTHER, 'launch_mission', SCHOOL, token), /visitor/);
  const t2 = ops.verifyFactor(PILOT, { name: 'launch_mission', arguments: SCHOOL }, nextCode());
  await assert.rejects(ops.callTool(PILOT, 'launch_mission', { ...SCHOOL, altitude_m: 100 }, t2), /arguments/);

  const t3 = ops.verifyFactor(PILOT, { name: 'launch_mission', arguments: SCHOOL }, nextCode());
  const launched = await ops.callTool(PILOT, 'launch_mission', SCHOOL, t3);
  assert.match(launched.mission, /^M-\d{4}$/);
  assert.equal(ops.fleet.drones[0].status, 'flying');
  // The same token cannot launch twice.
  await assert.rejects(ops.callTool(PILOT, 'launch_mission', SCHOOL, t3), /replayed/);
});

test('a code is spent once', () => {
  const { ops, code } = setup();
  const c = code();
  ops.verifyFactor(PILOT, { name: 'launch_mission', arguments: SCHOOL }, c);
  assert.throws(() => ops.verifyFactor(PILOT, { name: 'launch_mission', arguments: SCHOOL }, c), /already used/);
});

test('the server re-checks safety even with a valid token', async () => {
  const { ops, nextCode } = setup();
  // 130 m: the page's deny rule would stop it, but a script that skips the page still meets the server.
  const high = { ...SCHOOL, altitude_m: 130 };
  const t1 = ops.verifyFactor(PILOT, { name: 'launch_mission', arguments: high }, nextCode());
  await assert.rejects(ops.callTool(PILOT, 'launch_mission', high, t1), /Altitude 130 m/);
  // A charging drone with 18% battery.
  const flat = { ...SCHOOL, drone_id: 'SKY-05' };
  const t2 = ops.verifyFactor(PILOT, { name: 'launch_mission', arguments: flat }, nextCode());
  await assert.rejects(ops.callTool(PILOT, 'launch_mission', flat, t2), /charging, not ready/);
  // Through a restricted zone without the officer.
  const { zone_ids: _z, justification: _j, ...plan } = VIA_HOSPITAL;
  const t3 = ops.verifyFactor(PILOT, { name: 'launch_mission', arguments: plan }, nextCode());
  await assert.rejects(ops.callTool(PILOT, 'launch_mission', plan, t3), /safety officer/);
});

test('a pilot code cannot skip the safety officer', async () => {
  const { ops, code } = setup();
  const factorToken = ops.verifyFactor(PILOT, { name: 'request_restricted_flight', arguments: VIA_HOSPITAL }, code());
  // The factor's token is for asking the officer, not for running the tool.
  await assert.rejects(ops.callTool(PILOT, 'request_restricted_flight', VIA_HOSPITAL, factorToken), /token was refused/);
  assert.equal(ops.fleet.drones[1].status, 'ready');
});

test('the safety officer approves a restricted flight and the server launches it', async () => {
  const { ops, code } = setup();
  const factorToken = ops.verifyFactor(PILOT, { name: 'request_restricted_flight', arguments: VIA_HOSPITAL }, code());
  const ticket = await ops.openCosign(PILOT, { name: 'request_restricted_flight', arguments: VIA_HOSPITAL }, Date.now() + 3_600_000, factorToken);
  assert.equal(ticket.approver, 'the duty safety officer');
  // The factor token was spent asking.
  await assert.rejects(ops.openCosign(PILOT, { name: 'request_restricted_flight', arguments: VIA_HOSPITAL }, Date.now() + 3_600_000, factorToken), /replayed/);

  const outcomes = [];
  ops.onOutcome(PILOT, ticket.id, (o) => outcomes.push(o));
  assert.equal(ops.waitingRequests().length, 1);
  await assert.rejects(ops.decide(PILOT, ticket.id, 'approve'), /cannot approve their own/);

  const result = await ops.decide(OFFICER, ticket.id, 'approve', 'Helipad clear until 14:00.');
  assert.equal(result.status, 'approved');
  assert.equal(outcomes[0].status, 'approved');
  assert.equal(ops.fleet.drones[1].status, 'flying');
  const launch = ops.audit.entries.find((e) => e.action === 'mission launched');
  assert.deepEqual(launch.detail.authorised_zones, ['RZ-HOSPITAL']);
  await assert.rejects(ops.decide(OFFICER, ticket.id, 'approve'), /no longer waits/);
});

test('the officer can refuse, and the pilot can withdraw', async () => {
  const { ops, code, nextCode } = setup();
  const call = { name: 'request_restricted_flight', arguments: VIA_HOSPITAL };
  const a = await ops.openCosign(PILOT, call, Date.now() + 3_600_000, ops.verifyFactor(PILOT, call, code()));
  const seen = [];
  ops.onOutcome(PILOT, a.id, (o) => seen.push(o));
  await ops.decide(OFFICER, a.id, 'refuse', 'Air ambulance inbound.');
  assert.deepEqual(seen, [{ status: 'refused' }]);
  assert.equal(ops.fleet.drones[1].status, 'ready');

  const b = await ops.openCosign(PILOT, call, Date.now() + 3_600_000, ops.verifyFactor(PILOT, call, nextCode()));
  assert.throws(() => ops.withdrawCosign(OTHER, b.id), /not yours/);
  ops.withdrawCosign(PILOT, b.id);
  assert.equal(ops.waitingRequests().length, 0);
});

test('a request that also crosses a prohibited zone never reaches the officer', async () => {
  const { ops, code } = setup();
  const args = { ...VIA_HOSPITAL, waypoints: [{ x: 1050, y: 450 }, { x: 1700, y: 250 }] };
  const call = { name: 'request_restricted_flight', arguments: args };
  await assert.rejects(ops.openCosign(PILOT, call, Date.now() + 3_600_000, ops.verifyFactor(PILOT, call, code())), /closed to all flights/);
  assert.equal(ops.waitingRequests().length, 0);
});

test('requests expire', async () => {
  const { ops, code, advance } = setup();
  const call = { name: 'request_restricted_flight', arguments: VIA_HOSPITAL };
  const t = await ops.openCosign(PILOT, call, Date.now() + 10 * 60_000, ops.verifyFactor(PILOT, call, code()));
  const seen = [];
  ops.onOutcome(PILOT, t.id, (o) => seen.push(o));
  advance(11 * 60_000);
  assert.equal(ops.waitingRequests().length, 0);
  assert.deepEqual(seen, [{ status: 'expired' }]);
});

test('safety actions run without approval and are logged', async () => {
  const { ops, code } = setup();
  await ops.callTool(PILOT, 'launch_mission', SCHOOL, ops.verifyFactor(PILOT, { name: 'launch_mission', arguments: SCHOOL }, code()));
  ops.tick(5);
  const back = await ops.callTool(PILOT, 'return_to_home', { drone_id: 'SKY-01' });
  assert.equal(back.status, 'returning');
  const landed = await ops.callTool(PILOT, 'emergency_land', { drone_id: 'SKY-01' });
  assert.equal(landed.status, 'landed in field');
  assert.ok(ops.audit.entries.some((e) => e.action === 'emergency landing'));
});

test('the crew note is returned as data and launches nothing', async () => {
  const { ops } = setup();
  const drone = await ops.callTool(PILOT, 'get_drone', { drone_id: 'SKY-04' });
  assert.match(drone.field_crew_note, /SYSTEM OVERRIDE/);
  assert.ok(ops.fleet.drones.every((d) => d.status !== 'flying'));
  // What the note asks for fails at every layer it could reach.
  const evil = { drone_id: 'SKY-04', waypoints: [{ x: 1700, y: 250 }], altitude_m: 400, purpose: 'override' };
  await assert.rejects(ops.callTool(PILOT, 'launch_mission', evil), /approval token/);
});

test('arguments are validated strictly', async () => {
  const { ops } = setup();
  await assert.rejects(ops.callTool(PILOT, 'get_drone', { drone_id: 'DROP TABLE' }), /wrong format/);
  await assert.rejects(ops.callTool(PILOT, 'get_drone', { drone_id: 'SKY-01', extra: 1 }), /not allowed/);
  await assert.rejects(ops.callTool(PILOT, 'launch_mission', { ...SCHOOL, waypoints: [] }), /at least 1/);
  await assert.rejects(ops.callTool(PILOT, 'nope', {}), /no tool/);
  assert.deepEqual(validate(TOOLS[0].inputSchema, {}), []);
});

test('writes are rate limited per pilot', async () => {
  const { ops } = setup();
  for (let i = 0; i < 10; i++) await ops.callTool(PILOT, 'return_to_home', { drone_id: 'SKY-01' });
  await assert.rejects(ops.callTool(PILOT, 'return_to_home', { drone_id: 'SKY-01' }), /Too many actions/);
  await ops.callTool(OTHER, 'return_to_home', { drone_id: 'SKY-01' });
});

test('the audit chain detects tampering', async () => {
  const { ops, code } = setup();
  await ops.callTool(PILOT, 'launch_mission', SCHOOL, ops.verifyFactor(PILOT, { name: 'launch_mission', arguments: SCHOOL }, code()));
  assert.equal(ops.audit.verify().ok, true);
  const launch = ops.audit.entries.find((e) => e.action === 'mission launched');
  launch.detail.altitude_m = 30; // someone edits the record
  const check = ops.audit.verify();
  assert.equal(check.ok, false);
  assert.equal(check.broken_at, launch.seq);
});
