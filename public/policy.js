// The chat's approval policy (AI Connect tool approval). It decides in the page which calls need a person; the server
// still refuses any write that arrives without the approval token those people's checks produce.
//
//   read tools               run at once (the server marks them readOnlyHint; the model must agree each call)
//   return_to_home           allow: a safety action never waits for a card
//   emergency_land           ask: one click, since the crew must then recover the drone from the field
//   launch_mission > 120 m   deny: refused in the page before anyone is asked
//   launch_mission           verify: the pilot's authenticator code, checked by the server, which signs the token
//   request_restricted_flight  verify, then cosign: the pilot's code, then the duty safety officer decides on the
//                              officer desk and the server launches the approved flight itself
//   anything else            auto: the visitor's own model classifies the call; a block falls back to a card

async function post(path, body, signal) {
  const response = await fetch(path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status}).`);
  return data;
}

const callOf = (call) => ({ name: call.name, arguments: call.arguments });

function cosignOutcome(ticket, signal) {
  return new Promise((resolve, reject) => {
    const source = new EventSource(`/api/approval/cosign/outcome?id=${encodeURIComponent(ticket.id)}`);
    source.onmessage = (event) => {
      source.close();
      resolve(JSON.parse(event.data));
    };
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) reject(new Error('The outcome of the request could not be read.'));
    };
    signal.addEventListener('abort', () => {
      source.close();
      reject(signal.reason);
    }, { once: true });
  });
}

export const APPROVAL_POLICY = {
  mode: 'auto',
  rules: [
    { tool: 'launch_mission', when: (args) => Number(args.altitude_m) > 120, effect: 'deny' },
    { tool: 'launch_mission', effect: 'verify' },
    { tool: 'request_restricted_flight', effect: ['verify', 'cosign'] },
    { tool: 'return_to_home', effect: 'allow' },
    { tool: 'emergency_land', effect: 'ask' },
  ],
  factor: 'code',
  verifyAction: async ({ call, code, signal }) =>
    (await post('/api/approval/verify', { call: callOf(call), code }, signal)).token,
  requestCosign: ({ call, expiresAt, approvalToken, signal }) =>
    post('/api/approval/cosign', { call: callOf(call), expiresAt, approvalToken }, signal),
  cosignOutcome,
  withdrawCosign: (ticket) => post('/api/approval/cosign/withdraw', { id: ticket.id }),
  cosignTimeoutMs: 2 * 60 * 60_000,
};
