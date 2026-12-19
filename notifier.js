function planNotifier(cfg, rowsIn, auditIn) {
  const now = new Date(cfg.now);
  const today = istDate(now), mod = minutesIst(now), ts = istStamp(now);
  const inWindow = mod >= 420 && mod < 1380;
  const CAP = 10;
  const idPrefix = cfg.idPrefix || 'OPP-';
  const audits = [], sends = [], upd = {};
  const rows = rowsIn.filter(function (r) { return r && (r['Job / Project Title'] || r['Company / Client'] || r['Original URL'] || r['Opportunity ID']); }).map(function (r) { return Object.assign({}, r); });
  function setF(r, f) { Object.assign(r, f); upd[r.row_number] = Object.assign(upd[r.row_number] || {}, f); }
  function aud(ev, o) { audits.push(Object.assign(blankAudit(ts, today), { 'Event': ev }, o)); }
  const A = auditState(auditIn);
  const st = A.st, digest = A.digest;
  const used = slotsUsedOn(st, today);

  // 1. IDs (immutable once set)
  const byId = {}, fpById = {};
  rows.forEach(function (r) { const id = String(r['Opportunity ID'] || ''); if (id) { byId[id] = r; fpById[id] = String(r['Fingerprint'] || ''); } });
  rows.forEach(function (r) {
    if (String(r['Opportunity ID'] || '')) return;
    const f = fingerprintFor(r);
    const h = sha(f.fp).toUpperCase();
    let id = idPrefix + h.slice(0, 16), note = '';
    if (byId[id]) {
      if (fpById[id] === f.fp) {
        const base = id; let n = 1; id = base + '-D' + n;
        while (byId[id]) { n++; id = base + '-D' + n; }
        r.__dupRecord = base; note = 'duplicate-record of ' + base;
      } else { id = idPrefix + h.slice(0, 20); note = 'collision-extended'; }
    }
    byId[id] = r; fpById[id] = f.fp;
    setF(r, { 'Opportunity ID': id, 'Fingerprint Basis': f.basis, 'Fingerprint': f.fp, 'Canonical URL': f.canon });
    aud('ID_ASSIGNED', { 'Opportunity or App ID': id, 'Detail': f.basis + (note ? ' | ' + note : '') });
  });

  // 2. Routing of new rows (no Notification Status yet)
  rows.forEach(function (r) {
    if (String(r['Notification Status'] || '')) return;
    const score = Number(r['Match Score']);
    let status = '', lane = '', flags = String(r['Flags'] || ''), dupOf = '';
    if (r.__dupRecord) { status = 'Not Notified'; flags = addFlag(flags, 'Duplicate Record'); dupOf = r.__dupRecord; }
    else if (r['Fingerprint Basis'] === 'source-message') { status = 'Not Notified'; flags = addFlag(flags, 'Needs review'); }
    else if (!isFinite(score) || String(r['Match Score']).trim() === '') { status = 'Not Notified'; flags = addFlag(flags, 'No score'); }
    else if (score >= 80) { status = 'Pending'; lane = 'Immediate'; }
    else if (score >= 65) { status = 'Pending'; lane = 'Digest'; }
    else if (score >= 50) { status = 'Sheets Only'; }
    else { status = 'Not Notified'; }
    if (/naukri/i.test(String(r['Source'] || ''))) flags = addFlag(flags, 'Naukri profile outdated');
    const company = norm(r['Company / Client']), title = norm(r['Job / Project Title']), loc = norm(r['Location']);
    if (!r.__dupRecord && company && title) {
      const cand = rows.filter(function (o) {
        return o !== r && o['Opportunity ID'] && o.row_number < r.row_number && norm(o['Company / Client']) === company && norm(o['Job / Project Title']) === title && (norm(o['Location']) === loc || (isRemote(o) && isRemote(r)));
      });
      if (cand.length) {
        const first = cand[0];
        const sim = jaccard(tokens(r['Description']), tokens(first['Description']));
        const cross = norm(first['Source']) !== norm(r['Source']);
        dupOf = String(first['Opportunity ID']);
        if (cross && sim >= 0.9) {
          status = 'Not Notified'; lane = ''; flags = addFlag(flags, 'Duplicate (high confidence)');
          aud('DUPLICATE_SUPPRESSED', { 'Opportunity or App ID': r['Opportunity ID'], 'Detail': 'of ' + dupOf + ' sim=' + sim.toFixed(2) });
        } else {
          flags = addFlag(flags, 'Possible Duplicate – Needs Review');
          setF(first, { 'Flags': addFlag(first['Flags'], 'Possible Duplicate – Needs Review') });
          aud('POSSIBLE_DUPLICATE', { 'Opportunity or App ID': r['Opportunity ID'], 'Detail': 'of ' + dupOf + ' sim=' + sim.toFixed(2) });
        }
      }
    }
    const f = { 'Notification Status': status, 'Notification Lane': lane, 'Flags': flags, 'Status Updated At': ts, 'Status Updated By': 'system' };
    if (dupOf) f['Duplicate Of'] = dupOf;
    setF(r, f);
    aud('ROUTED', { 'Opportunity or App ID': r['Opportunity ID'], 'Lane': lane, 'New Status': status, 'Detail': 'score=' + r['Match Score'] });
  });

  // 3. Stale rule: Deferred for more than 7 days (from Deferred Since)
  rows.forEach(function (r) {
    if (r['Notification Status'] !== 'Deferred') return;
    const since = String(r['Deferred Since'] || '');
    if (!since) return;
    const ageDays = (Date.parse(today + 'T00:00:00+05:30') - Date.parse(since + 'T00:00:00+05:30')) / 86400000;
    if (ageDays > 7) {
      setF(r, { 'Notification Status': 'Stale', 'Flags': addFlag(r['Flags'], 'Stale'), 'Status Updated At': ts, 'Status Updated By': 'system' });
      aud('STALE_MARKED', { 'Opportunity or App ID': r['Opportunity ID'], 'Old Status': 'Deferred', 'New Status': 'Stale', 'Detail': 'deferred since ' + since });
    }
  });

  // 4. Eligibility. Viewed is never read here: only Save/Skip (Application Status) and audit state change eligibility.
  function eligible(r) {
    const id = r['Opportunity ID'];
    if (!id) return false;
    const ns = r['Notification Status'];
    if (ns !== 'Pending' && ns !== 'Deferred') return false;
    if (!appNew(r)) return false;
    const s = st[id];
    if (s && (s.state === 'ok' || s.state === 'intent' || s.state === 'uncertain')) return false;
    return !!laneOf(r);
  }
  function cmpImm(a, b) {
    const ca = a['Notification Status'] === 'Deferred' ? 0 : 1, cb = b['Notification Status'] === 'Deferred' ? 0 : 1;
    if (ca !== cb) return ca - cb;
    const sa = Number(a['Match Score']), sb = Number(b['Match Score']);
    if (sa !== sb) return sb - sa;
    const da = String(a['Deferred Since'] || ''), db = String(b['Deferred Since'] || '');
    if (da !== db) return da < db ? -1 : 1;
    return a.row_number - b.row_number;
  }
  function cmpDig(a, b) {
    const sa = Number(a['Match Score']), sb = Number(b['Match Score']);
    if (sa !== sb) return sb - sa;
    const ca = a['Notification Status'] === 'Deferred' ? 0 : 1, cb = b['Notification Status'] === 'Deferred' ? 0 : 1;
    if (ca !== cb) return ca - cb;
    return a.row_number - b.row_number;
  }
  function defer(r, lane) {
    if (r['Notification Status'] !== 'Pending') return;
    setF(r, { 'Notification Status': 'Deferred', 'Deferred Since': today, 'Deferred Reason': 'daily cap', 'Status Updated At': ts, 'Status Updated By': 'system' });
    aud('DEFERRED', { 'Opportunity or App ID': r['Opportunity ID'], 'Lane': lane, 'Old Status': 'Pending', 'New Status': 'Deferred', 'Detail': 'daily cap' });
  }
  function card(r, lane, digestDate) {
    const id = r['Opportunity ID'];
    return { kind: 'send', sendType: 'card', oppId: id, lane: lane, row_number: r.row_number, digestDate: digestDate || '', idemKey: id + '|auto', text: buildCard(r, cfg), viewUrl: viewUrl(r, cfg), cbSave: 'a:sv:' + id, cbPrepare: 'a:pr:' + id, cbSkip: 'a:sk:' + id };
  }

  // 5. Digest state for today
  const dg = digest[today] || {};
  const digestWindow = inWindow && mod >= 540;
  let digestMode = '';
  if (digestWindow) { if (!dg.intent) digestMode = 'start'; else if (!dg.done) digestMode = 'resume'; }
  const resumeRows = [];
  if (digestMode === 'resume') {
    (dg.ids || []).forEach(function (id) {
      const s = st[id]; const state = s ? s.state : 'none'; const r = byId[id];
      if (r && (state === 'none' || state === 'failed' || state === 'released') && appNew(r) && r['Notification Status'] === 'Pending') resumeRows.push(r);
    });
  }
  const slotsTotal = Math.max(0, CAP - used);
  const slotsImm = Math.max(0, slotsTotal - resumeRows.length);

  // 6. Immediate lane (Deferred 80+ first, then new 80+, highest score first)
  let immSel = [];
  if (inWindow) {
    const immCand = rows.filter(function (r) { return eligible(r) && laneOf(r) === 'Immediate'; }).sort(cmpImm);
    immSel = immCand.slice(0, slotsImm);
    immCand.slice(slotsImm).forEach(function (r) { defer(r, 'Immediate'); });
    immSel.forEach(function (r) { sends.push(card(r, 'Immediate', '')); });
  }

  // 7. Digest lane
  if (digestMode === 'start') {
    const slotsDig = Math.max(0, slotsTotal - immSel.length);
    const cand = rows.filter(function (r) { return eligible(r) && laneOf(r) === 'Digest'; }).sort(cmpDig);
    const sel = cand.slice(0, slotsDig), rest = cand.slice(slotsDig);
    rest.forEach(function (r) { defer(r, 'Digest'); });
    aud('DIGEST_INTENT', { 'Opportunity or App ID': 'DIGEST-' + today, 'Lane': 'Digest', 'Detail': JSON.stringify({ ids: sel.map(function (r) { return r['Opportunity ID']; }), candidates: cand.length, deferred: rest.length }) });
    let head;
    if (!sel.length && !rest.length) head = 'No new 65–79 opportunities today.';
    else if (!sel.length) head = 'Daily cap reached. ' + rest.length + ' opportunities deferred to tomorrow.';
    else head = '<b>Daily digest</b>: ' + sel.length + ' ' + (sel.length === 1 ? 'opportunity' : 'opportunities') + (rest.length ? '. ' + rest.length + ' more deferred (daily cap).' : '.');
    sends.push({ kind: 'send', sendType: 'header', digestDate: today, text: (cfg.label || '') + head });
    sel.forEach(function (r) { sends.push(card(r, 'Digest', today)); });
  } else if (digestMode === 'resume') {
    if (!dg.header) {
      const det = dg.detail || {};
      sends.push({ kind: 'send', sendType: 'header', digestDate: today, text: (cfg.label || '') + '<b>Daily digest</b> (resumed): ' + (dg.ids || []).length + ' cards' + (det.deferred ? ', ' + det.deferred + ' deferred (daily cap).' : '.') });
    }
    resumeRows.forEach(function (r) { sends.push(card(r, 'Digest', today)); });
    const allOk = (dg.ids || []).every(function (id) { return st[id] && st[id].state === 'ok'; });
    if (dg.header && allOk) aud('DIGEST_DONE', { 'Opportunity or App ID': 'DIGEST-' + today, 'Lane': 'Digest', 'Detail': 'all selected cards resolved' });
  }

  // 8. Uncertain sends: never resent; alert once after 30 minutes
  if (inWindow) {
    Object.keys(st).forEach(function (id) {
      const s = st[id];
      if (s.state === 'intent' && s.intentTs && (now - Date.parse(s.intentTs)) / 60000 >= 30) {
        aud('SEND_UNCERTAIN', { 'Opportunity or App ID': id, 'Result': 'uncertain', 'Detail': 'intent aged with no outcome' });
        s.state = 'uncertain'; s.uncertainTs = ts; s.alerted = false;
      } else if (s.state === 'uncertain' && !s.alerted && s.uncertainTs && (now - Date.parse(s.uncertainTs)) / 60000 >= 30) {
        const r = byId[id];
        aud('UNCERTAIN_ALERT_SENT', { 'Opportunity or App ID': id, 'Detail': 'alert queued' });
        sends.push({ kind: 'send', sendType: 'alert', oppId: id, text: (cfg.label || '') + '⚠️ A card may not have been delivered: <b>' + esc(cut(r ? r['Job / Project Title'] : id, 80)) + '</b>\nID: ' + esc(id) + '\nDid you receive it?', cbRc: 'a:rc:' + id, cbRl: 'a:rl:' + id });
      }
    });
  }

  // 9. Reconciliation: nothing is ever discarded
  const valid = { 'Pending': 1, 'Sending': 1, 'Notified': 1, 'Sheets Only': 1, 'Not Notified': 1, 'Deferred': 1, 'Stale': 1, 'TEST_ARCHIVED': 1 };
  const counts = {}; let bad = 0;
  rows.forEach(function (r) { const s = String(r['Notification Status'] || ''); counts[s] = (counts[s] || 0) + 1; if (!valid[s]) bad++; });
  const total = rows.length;
  let recon = 'ok';
  if (bad > 0 || (A.lastReconcileTotal !== null && total < A.lastReconcileTotal)) {
    recon = 'FAIL';
    aud('RECONCILE_FAIL', { 'Result': 'fail', 'Detail': 'total=' + total + ' last=' + A.lastReconcileTotal + ' invalidStatus=' + bad });
    if (inWindow) sends.push({ kind: 'send', sendType: 'text', text: (cfg.label || '') + '⚠️ Reconciliation check failed: ' + total + ' rows now, ' + A.lastReconcileTotal + ' previously, ' + bad + ' with invalid status.' });
  } else if (A.lastReconcileTotal === null || total !== A.lastReconcileTotal) {
    aud('RECONCILE_OK', { 'Result': 'ok', 'Detail': 'total=' + total + ' ' + JSON.stringify(counts) });
  }

  const items = [];
  Object.keys(upd).forEach(function (rn) { items.push(Object.assign({ kind: 'update', row_number: Number(rn) }, upd[rn])); });
  audits.forEach(function (a) { items.push(a); });
  sends.forEach(function (s) { items.push(s); });
  const summary = { today: today, minuteOfDay: mod, inWindow: inWindow, used: used, slotsTotal: slotsTotal, immediateSent: immSel.length, digestMode: digestMode, reconcile: recon, total: total, counts: counts, updates: Object.keys(upd).length, audits: audits.length, sends: sends.length };
  items.push({ kind: 'summary', summary: summary });
  return items;
}

function prepareSend(act, cfg) {
  const now = new Date(cfg.now), ts = istStamp(now), today = istDate(now);
  const out = Object.assign({}, act, { hasIntent: false, intentAudit: null, markSending: null });
  if (act.sendType === 'card') {
    out.hasIntent = true;
    out.intentAudit = Object.assign(blankAudit(ts, today), { 'Event': 'SEND_INTENT', 'Opportunity or App ID': act.oppId, 'Lane': act.lane, 'Idempotency Key': act.idemKey, 'Result': 'intent' });
    out.markSending = { row_number: act.row_number, 'Notification Status': 'Sending', 'Status Updated At': ts, 'Status Updated By': 'system' };
  }
  return out;
}

function simulateSend(act, cfg, counter) {
  const mode = (cfg.injectMap && act.oppId && cfg.injectMap[act.oppId]) || cfg.injectDefault || 'ok';
  if (mode === 'definite') return { ok: false, error: { message: 'Too Many Requests: retry after 5 (simulated 429)' } };
  if (mode === 'uncertain') return { ok: false, error: { message: 'ETIMEDOUT socket timeout (simulated)' } };
  return { ok: true, result: { message_id: 'SIM-' + (counter || 1) } };
}

function classifySend(act, res, cfg) {
  const now = new Date(cfg.now), ts = istStamp(now), today = istDate(now);
  let outcome = 'uncertain', mid = '', detail = '';
  if (res && (res.ok === true || (res.result && res.result.message_id))) { outcome = 'ok'; mid = String(res.result && res.result.message_id || ''); }
  else {
    const msg = String(res && res.error && (res.error.message || res.error.description) || res && res.message || '');
    detail = msg.slice(0, 200);
    if (/(\b400\b|\b401\b|\b403\b|\b404\b|\b429\b|Bad Request|Forbidden|Unauthorized|Too Many Requests|chat not found|can't parse|Not Found)/i.test(msg)) outcome = 'definite';
    else outcome = 'uncertain';
  }
  const base = blankAudit(ts, today);
  let audit, rowUpdate = null;
  if (act.sendType === 'card') {
    if (outcome === 'ok') {
      audit = Object.assign(base, { 'Event': 'SEND_OK', 'Opportunity or App ID': act.oppId, 'Lane': act.lane, 'Telegram Message ID': mid, 'Idempotency Key': act.idemKey, 'Result': 'ok' });
      rowUpdate = { row_number: act.row_number, 'Notification Status': 'Notified', 'Notification Lane': act.lane, 'Notified At': ts, 'Notified Date (IST)': today, 'Telegram Message ID': mid, 'Status Updated At': ts, 'Status Updated By': 'system' };
    } else if (outcome === 'definite') {
      audit = Object.assign(base, { 'Event': 'SEND_FAILED_DEFINITE', 'Opportunity or App ID': act.oppId, 'Lane': act.lane, 'Idempotency Key': act.idemKey, 'Result': 'definite-failure', 'Detail': detail });
      rowUpdate = { row_number: act.row_number, 'Notification Status': 'Pending', 'Status Updated At': ts, 'Status Updated By': 'system' };
    } else {
      audit = Object.assign(base, { 'Event': 'SEND_UNCERTAIN', 'Opportunity or App ID': act.oppId, 'Lane': act.lane, 'Idempotency Key': act.idemKey, 'Result': 'uncertain', 'Detail': detail });
    }
  } else if (act.sendType === 'header') {
    if (outcome === 'definite') audit = Object.assign(base, { 'Event': 'HEADER_SEND_FAILED', 'Opportunity or App ID': 'DIGEST-' + act.digestDate, 'Lane': 'Digest', 'Result': 'definite-failure', 'Detail': detail });
    else audit = Object.assign(base, { 'Event': 'DIGEST_HEADER_SENT', 'Opportunity or App ID': 'DIGEST-' + act.digestDate, 'Lane': 'Digest', 'Telegram Message ID': mid, 'Result': outcome === 'ok' ? 'ok' : 'uncertain-assumed-sent', 'Detail': detail });
  } else {
    audit = Object.assign(base, { 'Event': outcome === 'ok' ? 'TEXT_SENT' : 'TEXT_SEND_FAILED', 'Opportunity or App ID': act.oppId || '', 'Telegram Message ID': mid, 'Result': outcome, 'Detail': act.sendType + ' ' + detail });
  }
  return { outcome: outcome, audit: audit, rowUpdate: rowUpdate, hasRowUpdate: !!rowUpdate };
}
