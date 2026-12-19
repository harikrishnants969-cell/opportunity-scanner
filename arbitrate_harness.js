'use strict';
/*
 * Step 1 offline harness: proposed Arbitrate decision rules.
 *
 * IMPORTANT LIMITS
 * - This models the APPROVED SPECIFICATION (Phase 1.6 + decisions). It does NOT
 *   extract or execute the production n8n Arbitrate code.
 * - No network, n8n, Google Sheets, Telegram, credentials, webhooks or data tables.
 * - "Concurrency" below is SIMULATED with a deterministic timeline. It says nothing
 *   about real n8n Data Table visibility latency or atomicity.
 * - Because the rules were written alongside the tests, a PASS shows the spec is
 *   internally consistent, not that production behaves this way.
 */

const NOW = 1800000000; // fixed reference time, Unix seconds (UTC)
const MAX_CARD_AGE_S = 48 * 3600; // 172800: cutoff for Save/Skip only
const MAX_FUTURE_SKEW_S = 300; // tolerance for message.date ahead of local clock
const INTENT_TTL_S = 48 * 3600; // ASSUMED: production SEND_INTENT TTL not verified

// ---------- parsing ----------

function parseCallback(data) {
  if (typeof data !== 'string') return { ok: false, reason: 'malformed' };
  let m = /^a:(sv|pr|sk|cd):([A-Za-z0-9-]+):(\d{1,9})$/.exec(data);
  if (m) return { ok: true, action: m[1], oppId: m[2], rev: Number(m[3]) };
  if (/^a:(sv|pr|sk|cd):[A-Za-z0-9-]+$/.test(data)) {
    return { ok: false, reason: 'missing_revision' };
  }
  m = /^a:(rc|rl):([A-Za-z0-9-]+)$/.exec(data);
  if (m) return { ok: true, action: m[1], intentId: m[2] };
  return { ok: false, reason: 'malformed' };
}

// ---------- message.date validation (timezone-neutral Unix seconds) ----------

function validateMessageDate(message, nowS) {
  if (!message || typeof message !== 'object') return { ok: false, reason: 'date_missing' };
  const d = message.date;
  if (d === undefined || d === null) return { ok: false, reason: 'date_missing' };
  if (typeof d !== 'number' || !Number.isInteger(d)) return { ok: false, reason: 'date_invalid' };
  if (d === 0) return { ok: false, reason: 'date_inaccessible' }; // Telegram inaccessible-message sentinel
  if (d < 0) return { ok: false, reason: 'date_invalid' };
  const age = nowS - d;
  if (age < -MAX_FUTURE_SKEW_S) return { ok: false, reason: 'date_future' };
  if (age > MAX_CARD_AGE_S) return { ok: false, reason: 'card_older_than_48h' };
  return { ok: true, ageS: age };
}

// ---------- decision rules ----------

function arbitrate(cb, ctx) {
  const reject = (reason) => ({ accepted: false, reason, effects: null });
  const accept = (effects) => ({ accepted: true, reason: 'ok', effects });

  if (!ctx.authorised) return reject('unauthorised');
  if (ctx.processedCallbackIds.has(cb.id)) return reject('duplicate_callback');

  const p = parseCallback(cb.data);
  if (!p.ok) return reject(p.reason);

  // rc / rl: validated by Send Intent, NOT by Card Rev (decision 3)
  if (p.action === 'rc' || p.action === 'rl') {
    const it = ctx.intents[p.intentId];
    if (!it) return reject('intent_unknown');
    if (it.state === 'resolved') {
      return reject(it.resolvedBy === p.action ? 'replay' : 'intent_already_resolved');
    }
    if (it.state !== 'open') return reject('intent_' + it.state);
    if (ctx.nowS - it.createdAtS > INTENT_TTL_S) return reject('intent_expired');
    return accept({ intent: { id: p.intentId, resolvedBy: p.action } });
  }

  const opp = ctx.opp;
  if (p.oppId !== opp.id) return reject('opp_mismatch');

  // cd: no state change, no revision change (decision 1)
  if (p.action === 'cd') return accept({});

  // pr: must carry current revision (decision 2); no status/revision change assumed
  if (p.action === 'pr') {
    if (p.rev !== opp.cardRev) return reject('stale_revision');
    if (opp.status === 'Skipped') return reject('not_available_for_status'); // ASSUMED status rule
    return accept({});
  }

  // sv / sk: 48h cutoff (temporary) AND current revision (durable)
  const d = validateMessageDate(ctx.message, ctx.nowS);
  if (!d.ok) return reject(d.reason);
  if (p.rev !== opp.cardRev) return reject('stale_revision');

  const target = p.action === 'sv' ? 'Saved' : 'Skipped';
  if (opp.status === target) return reject('already_' + target.toLowerCase());
  const from = p.action === 'sv' ? ['New', 'Skipped'] : ['New', 'Saved'];
  if (!from.includes(opp.status)) return reject('transition_not_allowed'); // status set ASSUMED
  return accept({ status: target, cardRev: opp.cardRev + 1 });
}

function isTransition(res) {
  return Boolean(res.accepted && res.effects && (res.effects.status || res.effects.intent));
}

function applyEffects(ctx, eff) {
  if (eff.status) {
    ctx.opp.status = eff.status;
    ctx.opp.cardRev = eff.cardRev;
  }
  if (eff.intent) {
    const it = ctx.intents[eff.intent.id];
    it.state = 'resolved';
    it.resolvedBy = eff.intent.resolvedBy;
  }
}

// ---------- simulated concurrency (NOT n8n) ----------
// Each attempt inserts a lock row at insertAtMs, reads at insertAtMs + settleMs,
// and sees another attempt's row only if that row became visible by read time.
// Attempts with lower IDs are assumed to have been inserted first.
function simulateRace({ mode, attempts, settleMs, visMs, makeCtx, callback }) {
  const winners = [];
  for (const a of attempts) {
    if (mode === 'naive') {
      winners.push(a);
      continue;
    }
    const readAt = a.insertAtMs + settleMs;
    const visibleIds = attempts
      .filter((o) => o.id === a.id || o.insertAtMs + visMs <= readAt)
      .map((o) => o.id);
    if (Math.min(...visibleIds) === a.id) winners.push(a);
  }
  // Winners read the same snapshot (simultaneous), so each evaluates against a fresh copy
  const results = winners.map(() => arbitrate(callback, makeCtx()));
  const transitions = results.filter(isTransition).length;
  return { winners: winners.length, transitions, results };
}

// ---------- fixtures ----------

function ctxFor(over = {}) {
  return {
    nowS: NOW,
    authorised: true,
    message: { date: NOW - 3600 },
    intents: {},
    processedCallbackIds: new Set(),
    ...over,
    opp: { id: 'OPP-0012', status: 'New', cardRev: 7, ...(over.opp || {}) },
  };
}

const cb = (data, id = 'cbq-1') => ({ id, data });

function verdict(res, wantAccepted, wantReason) {
  const pass =
    res.accepted === wantAccepted && (wantReason === undefined || res.reason === wantReason);
  return { pass, evidence: `accepted=${res.accepted} reason=${res.reason}` };
}

// ---------- cases ----------

const cases = [];
const T = (id, group, desc, fn) => cases.push({ id, group, desc, fn });
const NT = (id, group, desc, reason) => cases.push({ id, group, desc, notTested: reason });

// Revision
T('R-01', 'revision', 'Save with current revision accepted', () => {
  const res = arbitrate(cb('a:sv:OPP-0012:7'), ctxFor());
  const pass = res.accepted && res.effects.status === 'Saved' && res.effects.cardRev === 8;
  return { pass, evidence: `accepted=${res.accepted} effects=${JSON.stringify(res.effects)}` };
});
T('R-02', 'revision', 'Old revision rejected (button 6, current 7)', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:6'), ctxFor()), false, 'stale_revision'));
T('R-03', 'revision', 'Missing revision rejected (a:sv:OPP-0012)', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012'), ctxFor()), false, 'missing_revision'));
T('R-04', 'revision', 'Old-style Skip button without revision rejected', () =>
  verdict(arbitrate(cb('a:sk:OPP-0012'), ctxFor()), false, 'missing_revision'));
T('R-05', 'revision', 'Revision zero accepted when current is zero', () => {
  const res = arbitrate(cb('a:sv:OPP-0012:0'), ctxFor({ opp: { cardRev: 0 } }));
  const pass = res.accepted && res.effects.cardRev === 1;
  return { pass, evidence: `accepted=${res.accepted} newRev=${res.effects && res.effects.cardRev}` };
});
T('R-06', 'revision', 'Revision zero rejected when current is 3', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:0'), ctxFor({ opp: { cardRev: 3 } })), false, 'stale_revision'));
T('R-07', 'revision', 'Non-numeric revision rejected as malformed', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:7x'), ctxFor()), false, 'malformed'));
T('R-08', 'revision', 'Revision ahead of current (9 vs 7) rejected', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:9'), ctxFor()), false, 'stale_revision'));
T('R-09', 'revision', 'Ten-digit revision rejected as malformed', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:1234567890'), ctxFor()), false, 'malformed'));

// Reversals
T('V-01', 'reversal', 'Skip from Saved with current revision accepted', () => {
  const res = arbitrate(cb('a:sk:OPP-0012:8'), ctxFor({ opp: { status: 'Saved', cardRev: 8 } }));
  const pass = res.accepted && res.effects.status === 'Skipped' && res.effects.cardRev === 9;
  return { pass, evidence: `accepted=${res.accepted} effects=${JSON.stringify(res.effects)}` };
});
T('V-02', 'reversal', 'Save from Skipped with current revision accepted', () => {
  const res = arbitrate(cb('a:sv:OPP-0012:8'), ctxFor({ opp: { status: 'Skipped', cardRev: 8 } }));
  const pass = res.accepted && res.effects.status === 'Saved' && res.effects.cardRev === 9;
  return { pass, evidence: `accepted=${res.accepted} effects=${JSON.stringify(res.effects)}` };
});
T('V-03', 'reversal', 'Stale Skip (rev 7) on Saved card (now rev 8) rejected', () =>
  verdict(
    arbitrate(cb('a:sk:OPP-0012:7'), ctxFor({ opp: { status: 'Saved', cardRev: 8 } })),
    false,
    'stale_revision'
  ));
T('V-04', 'reversal', 'Stale Save (rev 7) on Skipped card (now rev 8) rejected', () =>
  verdict(
    arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ opp: { status: 'Skipped', cardRev: 8 } })),
    false,
    'stale_revision'
  ));
T('V-05', 'reversal', 'Save on already-Saved with current revision: no-op, no revision bump', () => {
  const res = arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ opp: { status: 'Saved' } }));
  return verdict(res, false, 'already_saved');
});
T('V-06', 'reversal', 'Save from Applied rejected (status set ASSUMED)', () =>
  verdict(
    arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ opp: { status: 'Applied' } })),
    false,
    'transition_not_allowed'
  ));

// message.date
T('D-01', 'date', 'message missing -> rejected (date_missing)', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ message: undefined })), false, 'date_missing'));
T('D-02', 'date', 'date null -> rejected (date_missing)', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ message: { date: null } })), false, 'date_missing'));
T('D-03', 'date', 'date as string -> rejected (date_invalid)', () =>
  verdict(
    arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ message: { date: String(NOW - 60) } })),
    false,
    'date_invalid'
  ));
T('D-04', 'date', 'non-integer date -> rejected (date_invalid)', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ message: { date: NOW - 0.5 } })), false, 'date_invalid'));
T('D-05', 'date', 'date 0 (inaccessible message) -> rejected (date_inaccessible)', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ message: { date: 0 } })), false, 'date_inaccessible'));
T('D-06', 'date', 'negative date -> rejected (date_invalid)', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ message: { date: -5 } })), false, 'date_invalid'));
T('D-07', 'date', 'date 300 s in future (within skew) accepted', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ message: { date: NOW + 300 } })), true, 'ok'));
T('D-08', 'date', 'date 301 s in future rejected (date_future)', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ message: { date: NOW + 301 } })), false, 'date_future'));
T('D-09', 'date', 'age exactly 172800 s (48 h) accepted for Save', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ message: { date: NOW - 172800 } })), true, 'ok'));
T('D-10', 'date', 'age 172801 s rejected for Save and Skip (card_older_than_48h)', () => {
  const sv = arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ message: { date: NOW - 172801 } }));
  const sk = arbitrate(cb('a:sk:OPP-0012:7'), ctxFor({ message: { date: NOW - 172801 } }));
  const pass = !sv.accepted && sv.reason === 'card_older_than_48h' && !sk.accepted && sk.reason === 'card_older_than_48h';
  return { pass, evidence: `sv=${sv.reason} sk=${sk.reason}` };
});
T('D-11', 'date', '3-day-old card rejected even with current revision (cutoff is independent)', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ message: { date: NOW - 3 * 86400 } })), false, 'card_older_than_48h'));
T('D-12', 'date', '1-day-old card with current revision accepted', () =>
  verdict(arbitrate(cb('a:sv:OPP-0012:7'), ctxFor({ message: { date: NOW - 86400 } })), true, 'ok'));

// Prepare (pr)
T('P-01', 'prepare', 'Prepare with current revision accepted, no status/revision change', () => {
  const res = arbitrate(cb('a:pr:OPP-0012:7'), ctxFor());
  const pass = res.accepted && res.effects.status === undefined && res.effects.cardRev === undefined;
  return { pass, evidence: `accepted=${res.accepted} effects=${JSON.stringify(res.effects)}` };
});
T('P-02', 'prepare', 'Prepare with stale revision rejected', () =>
  verdict(arbitrate(cb('a:pr:OPP-0012:6'), ctxFor()), false, 'stale_revision'));
T('P-03', 'prepare', 'Prepare with missing revision rejected', () =>
  verdict(arbitrate(cb('a:pr:OPP-0012'), ctxFor()), false, 'missing_revision'));
T('P-04', 'prepare', 'Prepare on 3-day-old card with current revision accepted (outside 48 h rule as scoped)', () =>
  verdict(arbitrate(cb('a:pr:OPP-0012:7'), ctxFor({ message: { date: NOW - 3 * 86400 } })), true, 'ok'));
T('P-05', 'prepare', 'Prepare on Skipped rejected (status rule ASSUMED)', () =>
  verdict(arbitrate(cb('a:pr:OPP-0012:7'), ctxFor({ opp: { status: 'Skipped' } })), false, 'not_available_for_status'));

// cd
T('C-01', 'cd', 'View (cd) changes neither status nor Card Rev', () => {
  const res = arbitrate(cb('a:cd:OPP-0012:7'), ctxFor());
  const pass = res.accepted && JSON.stringify(res.effects) === '{}';
  return { pass, evidence: `accepted=${res.accepted} effects=${JSON.stringify(res.effects)}` };
});
NT('C-02', 'cd', 'cd without revision handling', 'Decision not recorded: whether cd requires a current revision is unresolved');

// Send Intent (rc / rl): not revision-dependent
T('I-01', 'intent', 'rc on valid open intent accepted and resolved', () => {
  const ctx = ctxFor({ intents: { 'SI-0001': { state: 'open', createdAtS: NOW - 3600 } } });
  const res = arbitrate(cb('a:rc:SI-0001'), ctx);
  return { pass: res.accepted && res.effects.intent.resolvedBy === 'rc', evidence: `accepted=${res.accepted} reason=${res.reason}` };
});
T('I-02', 'intent', 'rl on valid open intent accepted and resolved', () => {
  const ctx = ctxFor({ intents: { 'SI-0001': { state: 'open', createdAtS: NOW - 3600 } } });
  const res = arbitrate(cb('a:rl:SI-0001'), ctx);
  return { pass: res.accepted && res.effects.intent.resolvedBy === 'rl', evidence: `accepted=${res.accepted} reason=${res.reason}` };
});
T('I-03', 'intent', 'Replay of same rc (new callback id) after resolution rejected', () => {
  const ctx = ctxFor({ intents: { 'SI-0001': { state: 'open', createdAtS: NOW - 3600 } } });
  const first = arbitrate(cb('a:rc:SI-0001', 'cbq-1'), ctx);
  applyEffects(ctx, first.effects);
  const second = arbitrate(cb('a:rc:SI-0001', 'cbq-2'), ctx);
  return { pass: first.accepted && !second.accepted && second.reason === 'replay', evidence: `first=${first.reason} second=${second.reason}` };
});
T('I-04', 'intent', 'rl after rc on same intent rejected (intent_already_resolved)', () => {
  const ctx = ctxFor({ intents: { 'SI-0001': { state: 'open', createdAtS: NOW - 3600 } } });
  applyEffects(ctx, arbitrate(cb('a:rc:SI-0001', 'cbq-1'), ctx).effects);
  return verdict(arbitrate(cb('a:rl:SI-0001', 'cbq-2'), ctx), false, 'intent_already_resolved');
});
T('I-05', 'intent', 'Open intent older than TTL (49 h) rejected (intent_expired)', () =>
  verdict(
    arbitrate(cb('a:rc:SI-0001'), ctxFor({ intents: { 'SI-0001': { state: 'open', createdAtS: NOW - 49 * 3600 } } })),
    false,
    'intent_expired'
  ));
T('I-06', 'intent', 'Open intent exactly at TTL (48 h) accepted [TTL ASSUMED]', () =>
  verdict(
    arbitrate(cb('a:rc:SI-0001'), ctxFor({ intents: { 'SI-0001': { state: 'open', createdAtS: NOW - 172800 } } })),
    true,
    'ok'
  ));
T('I-07', 'intent', 'Unknown intent rejected (intent_unknown)', () =>
  verdict(arbitrate(cb('a:rc:SI-9999'), ctxFor()), false, 'intent_unknown'));
T('I-08', 'intent', 'rc carrying a revision suffix rejected as malformed', () =>
  verdict(
    arbitrate(cb('a:rc:SI-0001:7'), ctxFor({ intents: { 'SI-0001': { state: 'open', createdAtS: NOW - 60 } } })),
    false,
    'malformed'
  ));
T('I-09', 'intent', 'rc accepted when Card Rev has moved on (not revision-dependent)', () =>
  verdict(
    arbitrate(cb('a:rc:SI-0001'), ctxFor({ opp: { cardRev: 9 }, intents: { 'SI-0001': { state: 'open', createdAtS: NOW - 60 } } })),
    true,
    'ok'
  ));
T('I-10', 'intent', 'rc accepted on a 3-day-old message (48 h cutoff does not apply to rc/rl)', () =>
  verdict(
    arbitrate(cb('a:rc:SI-0001'), ctxFor({ message: { date: NOW - 3 * 86400 }, intents: { 'SI-0001': { state: 'open', createdAtS: NOW - 3600 } } })),
    true,
    'ok'
  ));
T('I-11', 'intent', 'Intent in cancelled state rejected (state model ASSUMED)', () =>
  verdict(
    arbitrate(cb('a:rc:SI-0001'), ctxFor({ intents: { 'SI-0001': { state: 'cancelled', createdAtS: NOW - 60 } } })),
    false,
    'intent_cancelled'
  ));

// Ledger / redelivery / double press (sequential)
T('L-01', 'ledger', 'Same callback id delivered twice: one transition only', () => {
  const ctx = ctxFor();
  const first = arbitrate(cb('a:sv:OPP-0012:7', 'cbq-1'), ctx);
  applyEffects(ctx, first.effects);
  ctx.processedCallbackIds.add('cbq-1');
  const second = arbitrate(cb('a:sv:OPP-0012:7', 'cbq-1'), ctx);
  return { pass: first.accepted && second.reason === 'duplicate_callback', evidence: `first=${first.reason} second=${second.reason}` };
});
T('L-02', 'ledger', 'Redelivery after ledger loss: stale revision still blocks (stateless idempotency)', () => {
  const ctx = ctxFor();
  const first = arbitrate(cb('a:sv:OPP-0012:7', 'cbq-1'), ctx);
  applyEffects(ctx, first.effects);
  const afterLoss = ctxFor({ opp: { status: ctx.opp.status, cardRev: ctx.opp.cardRev } }); // empty ledger
  const second = arbitrate(cb('a:sv:OPP-0012:7', 'cbq-1'), afterLoss);
  return { pass: first.accepted && second.reason === 'stale_revision', evidence: `first=${first.reason} second=${second.reason} rev=${ctx.opp.cardRev}` };
});
T('L-03', 'ledger', 'Double press: Save (rev 7) then Skip (rev 7) on same card -> Skip rejected', () => {
  const ctx = ctxFor();
  const save = arbitrate(cb('a:sv:OPP-0012:7', 'cbq-1'), ctx);
  applyEffects(ctx, save.effects);
  const skip = arbitrate(cb('a:sk:OPP-0012:7', 'cbq-2'), ctx);
  return { pass: save.accepted && skip.reason === 'stale_revision' && ctx.opp.status === 'Saved', evidence: `save=${save.reason} skip=${skip.reason} status=${ctx.opp.status}` };
});

// Simulated concurrency (NOT n8n Data Table behaviour)
const three = [
  { id: 1, insertAtMs: 0 },
  { id: 2, insertAtMs: 50 },
  { id: 3, insertAtMs: 100 },
];
const dupSave = cb('a:sv:OPP-0012:7', 'cbq-dup');
T('S-01', 'concurrency-SIM', 'DEMONSTRATION: 3 identical Saves, no lock -> multiple transitions (risk shown)', () => {
  const r = simulateRace({ mode: 'naive', attempts: three, settleMs: 0, visMs: 0, makeCtx: () => ctxFor(), callback: dupSave });
  return { pass: r.transitions > 1, evidence: `winners=${r.winners} transitions=${r.transitions}` };
});
T('S-02', 'concurrency-SIM', 'Lock with settle 500 ms, visibility 200 ms: exactly one transition', () => {
  const r = simulateRace({ mode: 'locked', attempts: three, settleMs: 500, visMs: 200, makeCtx: () => ctxFor(), callback: dupSave });
  return { pass: r.winners === 1 && r.transitions === 1, evidence: `winners=${r.winners} transitions=${r.transitions}` };
});
T('S-03', 'concurrency-SIM', 'Lock with settle 100 ms < visibility 200 ms: detects unsafe settle (>1 winner)', () => {
  const r = simulateRace({ mode: 'locked', attempts: three, settleMs: 100, visMs: 200, makeCtx: () => ctxFor(), callback: dupSave });
  return { pass: r.transitions > 1, evidence: `winners=${r.winners} transitions=${r.transitions}` };
});
T('S-04', 'concurrency-SIM', 'Settle equal to visibility (200 ms) on this schedule: one transition', () => {
  const r = simulateRace({ mode: 'locked', attempts: three, settleMs: 200, visMs: 200, makeCtx: () => ctxFor(), callback: dupSave });
  return { pass: r.transitions === 1, evidence: `winners=${r.winners} transitions=${r.transitions} (schedule-specific)` };
});
T('S-05', 'concurrency-SIM', 'All inserts at same instant, zero visibility delay: one transition', () => {
  const same = [{ id: 1, insertAtMs: 0 }, { id: 2, insertAtMs: 0 }, { id: 3, insertAtMs: 0 }];
  const r = simulateRace({ mode: 'locked', attempts: same, settleMs: 0, visMs: 0, makeCtx: () => ctxFor(), callback: dupSave });
  return { pass: r.transitions === 1, evidence: `winners=${r.winners} transitions=${r.transitions}` };
});
T('S-06', 'concurrency-SIM', 'Ten attempts spread 0-450 ms, settle 500, visibility 200: one transition', () => {
  const ten = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, insertAtMs: i * 50 }));
  const r = simulateRace({ mode: 'locked', attempts: ten, settleMs: 500, visMs: 200, makeCtx: () => ctxFor(), callback: dupSave });
  return { pass: r.transitions === 1, evidence: `winners=${r.winners} transitions=${r.transitions}` };
});
T('S-07', 'concurrency-SIM', 'Three identical rc callbacks under lock: one intent resolution', () => {
  const rc = cb('a:rc:SI-0001', 'cbq-rc');
  const r = simulateRace({
    mode: 'locked', attempts: three, settleMs: 500, visMs: 200,
    makeCtx: () => ctxFor({ intents: { 'SI-0001': { state: 'open', createdAtS: NOW - 60 } } }),
    callback: rc,
  });
  return { pass: r.transitions === 1, evidence: `winners=${r.winners} resolutions=${r.transitions}` };
});

// Not tested in this harness
NT('NT-01', 'scope', 'Production Arbitrate code executed', 'Harness models the specification; production code was not extracted or run');
NT('NT-02', 'scope', 'Authorisation gate (sender + private chat ID)', 'Passed in as a boolean; the real gate is not built yet');
NT('NT-03', 'scope', 'Data Table atomicity and insert-to-read visibility latency', 'Needs the local n8n TEST instance (Step 2 or later)');
NT('NT-04', 'scope', 'Insert order equals row ID order in Data Tables', 'Assumed by S-series cases; verify in TEST');
NT('NT-05', 'scope', 'Real Telegram message.date, inaccessible-message and edit behaviour', 'Modelled from Bot API knowledge; needs a test bot');
NT('NT-06', 'scope', 'Production SEND_INTENT schema, states and TTL', 'Not verified; I-series uses ASSUMED states and TTL');
NT('NT-07', 'scope', 'Production status set (Applied, other statuses)', 'Status names beyond New/Saved/Skipped are assumed');
NT('NT-08', 'scope', 'Card Rev column write in Google Sheets', 'Sheet write semantics not tested; no Sheets access in this step');
NT('NT-09', 'scope', 'Real settle delay under Telegram and n8n load', 'Simulation only; no measured latency');

// ---------- runner ----------

const counts = { PASS: 0, FAIL: 0, NOT_TESTED: 0 };
const lines = [];
for (const c of cases) {
  if (c.notTested) {
    counts.NOT_TESTED++;
    lines.push(`${c.id} [${c.group}] NOT_TESTED - ${c.desc}\n    reason: ${c.notTested}`);
    continue;
  }
  let status;
  let evidence;
  try {
    const r = c.fn();
    status = r.pass ? 'PASS' : 'FAIL';
    evidence = r.evidence;
  } catch (err) {
    status = 'FAIL';
    evidence = `exception: ${err.message}`;
  }
  counts[status]++;
  lines.push(`${c.id} [${c.group}] ${status} - ${c.desc}\n    evidence: ${evidence}`);
}

console.log(lines.join('\n'));
console.log('\n==== SUMMARY ====');
console.log(`PASS: ${counts.PASS}  FAIL: ${counts.FAIL}  NOT_TESTED: ${counts.NOT_TESTED}  TOTAL: ${cases.length}`);
console.log('Simulated concurrency (S-series) is NOT evidence of n8n Data Table behaviour.');
process.exitCode = counts.FAIL > 0 ? 1 : 0;
