const vm = require('vm'), fs = require('fs');
const ctx = vm.createContext({ unescape, encodeURIComponent, Date, Math, JSON, Object, String, Number, isFinite, parseInt, Array });
['common.js', 'notifier.js'].forEach(function (f) { vm.runInContext(fs.readFileSync(__dirname + '/' + f, 'utf8'), ctx); });
vm.runInContext('globalThis.L = { planNotifier, prepareSend, classifySend, simulateSend, auditState, slotsUsedOn, buildCard, istDate };', ctx);
const L = ctx.L;

function World() {
  this.rows = []; this.audit = []; this.sent = []; this.nextRow = 2; this.counter = 0;
}
World.prototype.addRow = function (o) {
  const r = Object.assign({ 'Date Found': '2026-11-18', 'Opportunity Type': 'Job', 'Source': 'LinkedIn', 'Application Status': 'New', 'Location': 'Remote', 'Work Arrangement': 'Remote', 'Description': 'desc ' + this.nextRow, 'Reasons for Match': 'fits', 'Missing Requirements': 'None identified', 'Salary / Project Budget': 'Not disclosed' }, o);
  r.row_number = this.nextRow++;
  this.rows.push(r); return r;
};
World.prototype.row = function (id) { return this.rows.find(function (r) { return r['Opportunity ID'] === id; }); };
World.prototype.tick = function (nowIso, opts) {
  opts = opts || {};
  const cfg = Object.assign({ now: nowIso, idPrefix: 'TST-', label: '[TEST] ', fallbackUrl: 'https://example.com/sheet', injectMap: {}, injectDefault: 'ok' }, opts.cfg || {});
  const items = L.planNotifier(cfg, JSON.parse(JSON.stringify(this.rows)), this.audit.map(function (a) { return a; }));
  const log = { items: items, sent: [], crashed: false, summary: items[items.length - 1].summary };
  const world = this;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.kind === 'update') {
      const r = world.rows.find(function (x) { return x.row_number === it.row_number; });
      Object.keys(it).forEach(function (k) { if (k !== 'kind' && k !== 'row_number') r[k] = it[k]; });
    } else if (it.kind === 'audit') {
      world.audit.push(it);
    } else if (it.kind === 'send') {
      const p = L.prepareSend(it, cfg);
      if (p.hasIntent) {
        world.audit.push(p.intentAudit);
        const r = world.rows.find(function (x) { return x.row_number === p.markSending.row_number; });
        Object.keys(p.markSending).forEach(function (k) { if (k !== 'row_number') r[k] = p.markSending[k]; });
        if (opts.crashAfterIntent && opts.crashAfterIntent === it.oppId) { log.crashed = true; return log; }
      }
      world.counter++;
      const res = L.simulateSend(it, cfg, world.counter);
      const c = L.classifySend(it, res, cfg);
      if (res.ok) world.sent.push(it); // actually delivered
      if (res.ok || (opts.deliveredEvenIfError && opts.deliveredEvenIfError === it.oppId)) { if (!res.ok) world.sent.push(it); }
      log.sent.push({ type: it.sendType, id: it.oppId, outcome: c.outcome, text: it.text });
      if (opts.failAuditWrite && c.outcome === 'ok' && opts.failAuditWrite === it.oppId) { /* SEND_OK write fails: row stays Sending, no audit */ continue; }
      world.audit.push(c.audit);
      if (c.rowUpdate) {
        const r = world.rows.find(function (x) { return x.row_number === c.rowUpdate.row_number; });
        Object.keys(c.rowUpdate).forEach(function (k) { if (k !== 'row_number') r[k] = c.rowUpdate[k]; });
      }
    }
  }
  return log;
};
World.prototype.status = function (id) { const r = this.row(id); return r ? r['Notification Status'] : null; };
World.prototype.byTitle = function (t) { return this.rows.find(function (r) { return r['Job / Project Title'] === t; }); };
module.exports = { World: World, L: L };
