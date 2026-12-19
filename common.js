const IST_MS = 330 * 60 * 1000;
function istDate(d) { return new Date(d.getTime() + IST_MS).toISOString().slice(0, 10); }
function istStamp(d) { return new Date(d.getTime() + IST_MS).toISOString().replace('Z', '+05:30'); }
function minutesIst(d) { const t = new Date(d.getTime() + IST_MS); return t.getUTCHours() * 60 + t.getUTCMinutes(); }
function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function cut(s, n) { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
function addFlag(existing, flag) {
  const parts = String(existing || '').split(' | ').map(function (x) { return x.trim(); }).filter(Boolean);
  if (parts.indexOf(flag) < 0) parts.push(flag);
  return parts.join(' | ');
}
function sha256(ascii) {
  function rightRotate(v, a) { return (v >>> a) | (v << (32 - a)); }
  var maxWord = Math.pow(2, 32), lengthProperty = 'length', i, j, result = '';
  var words = [], asciiBitLength = ascii[lengthProperty] * 8;
  var hash = [], k = [], primeCounter = 0, isComposite = {};
  for (var candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (i = 0; i < 313; i += candidate) isComposite[i] = candidate;
      hash[primeCounter] = (Math.pow(candidate, .5) * maxWord) | 0;
      k[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
    }
  }
  ascii += '\x80';
  while (ascii[lengthProperty] % 64 - 56) ascii += '\x00';
  for (i = 0; i < ascii[lengthProperty]; i++) {
    j = ascii.charCodeAt(i);
    if (j >> 8) return '';
    words[i >> 2] |= j << ((3 - i) % 4) * 8;
  }
  words[words[lengthProperty]] = ((asciiBitLength / maxWord) | 0);
  words[words[lengthProperty]] = (asciiBitLength);
  for (j = 0; j < words[lengthProperty];) {
    var w = words.slice(j, j += 16);
    var oldHash = hash;
    hash = hash.slice(0, 8);
    for (i = 0; i < 64; i++) {
      var w15 = w[i - 15], w2 = w[i - 2];
      var a = hash[0], e = hash[4];
      var temp1 = hash[7] + (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) + ((e & hash[5]) ^ ((~e) & hash[6])) + k[i]
        + (w[i] = (i < 16) ? w[i] : (w[i - 16] + (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) + w[i - 7] + (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) | 0);
      var temp2 = (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
      hash = [(temp1 + temp2) | 0].concat(hash);
      hash[4] = (hash[4] + temp1) | 0;
    }
    for (i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
  }
  for (i = 0; i < 8; i++) for (j = 3; j + 1; j--) { var b = (hash[i] >> (j * 8)) & 255; result += ((b < 16) ? 0 : '') + b.toString(16); }
  return result;
}
function sha(s) { return sha256(unescape(encodeURIComponent(String(s)))); }
function canonicalUrl(u) {
  u = String(u || '').trim();
  if (!/^https?:\/\//i.test(u)) return '';
  const m = u.match(/^(https?):\/\/([^\/?#]+)([^?#]*)(\?[^#]*)?/i);
  if (!m) return '';
  const host = m[2].toLowerCase().replace(/^www\./, '');
  const path = (m[3] || '').replace(/\/+$/, '');
  const q = m[4] ? m[4].slice(1).split('&').filter(function (p) {
    const key = p.split('=')[0].toLowerCase();
    return key && !/^(utm_.*|fbclid|gclid|ref|refid|trk|trackingid|tracking|src|source|campaign|mc_.*|_hsenc|_hsmi)$/.test(key);
  }).sort().join('&') : '';
  return host + path + (q ? '?' + q : '');
}
function platformId(url) {
  const u = String(url || '');
  let m;
  if ((m = u.match(/linkedin\.com\/(?:comm\/)?jobs\/view\/(?:[^\/?#]*?-)?(\d{6,})/i)) || (m = u.match(/linkedin\.com\/[^?#]*[?&]currentJobId=(\d{6,})/i))) return ['linkedin', m[1]];
  if ((m = u.match(/indeed\.[a-z.]+\/[^#]*[?&]v?jk=([0-9a-f]{8,})/i))) return ['indeed', m[1].toLowerCase()];
  if ((m = u.match(/naukri\.com\/[^?#]*-(\d{8,})(?:[?#]|$)/i))) return ['naukri', m[1]];
  if ((m = u.match(/wellfound\.com\/(?:company\/[^\/]+\/)?jobs\/(\d+)/i))) return ['wellfound', m[1]];
  if ((m = u.match(/upwork\.com\/[^?#]*~([0-9a-f]{10,})/i))) return ['upwork', m[1].toLowerCase()];
  if ((m = u.match(/foundit\.in\/[^?#]*-(\d{6,})(?:[?#]|$)/i))) return ['foundit', m[1]];
  return null;
}
function fingerprintFor(r) {
  const url = r['Original URL'];
  const pid = platformId(url);
  const canon = canonicalUrl(url);
  const company = norm(r['Company / Client']);
  const title = norm(r['Job / Project Title']);
  const loc = norm(r['Location']);
  const src = norm(r['Source']);
  if (pid) return { basis: 'platform-id', fp: 'p|' + pid[0] + '|' + pid[1], canon: canon };
  if (canon) return { basis: 'url', fp: 'u|' + canon, canon: canon };
  if (company && title) return { basis: 'composite', fp: 'c|' + src + '|' + company + '|' + title + '|' + loc + '|' + String(r['Date Found'] || '') + '|r' + r.row_number, canon: '' };
  return { basis: 'source-message', fp: 'm|' + src + '|' + String(r['Date Found'] || '') + '|r' + r.row_number, canon: '' };
}
function tokens(s) {
  const t = String(s || '').toLowerCase().slice(0, 1500).match(/[a-z0-9]{3,}/g) || [];
  const o = {};
  t.forEach(function (w) { o[w] = 1; });
  return o;
}
function jaccard(a, b) {
  const ka = Object.keys(a), kb = Object.keys(b);
  if (!ka.length || !kb.length) return 0;
  let inter = 0;
  ka.forEach(function (k) { if (b[k]) inter++; });
  return inter / (ka.length + kb.length - inter);
}
function isRemote(r) { return /remote|anywhere|worldwide/i.test(String(r['Location'] || '') + ' ' + String(r['Work Arrangement'] || '')); }
function laneOf(r) {
  const s = Number(r['Match Score']);
  if (!isFinite(s) || String(r['Match Score']).trim() === '') return '';
  return s >= 80 ? 'Immediate' : s >= 65 ? 'Digest' : '';
}
function appNew(r) { const s = String(r['Application Status'] || 'New').trim(); return s === '' || s === 'New'; }
function viewUrl(r, cfg) { const u = String(r['Original URL'] || '').trim(); return /^https?:\/\//i.test(u) ? u : cfg.fallbackUrl; }
function buildCard(r, cfg, opts) {
  opts = opts || {};
  const score = Number(r['Match Score']);
  const badge = score >= 80 ? '🔥 High priority' : '👍 Good match';
  const rawPay = String(r['Salary / Project Budget'] || '');
  const per = r['Compensation Period'] && r['Compensation Period'] !== 'Not stated' ? ' (' + r['Compensation Period'] + ')' : '';
  const pay = rawPay && !/^not disclosed$/i.test(rawPay) ? cut(rawPay, 90) + per : 'Not disclosed';
  const concern = r['Notes'] && !/^none/i.test(String(r['Notes'])) ? r['Notes'] : (r['Missing Requirements'] || 'None identified');
  const flags = String(r['Flags'] || '');
  let t = (cfg.label || '') + badge + ' · Score <b>' + esc(isFinite(score) ? score : 'n/a') + '</b>/100\n'
    + '<b>' + esc(cut(r['Job / Project Title'], 90)) + '</b>\n'
    + '🏢 ' + esc(cut(r['Company / Client'] || 'Not stated', 60)) + ' · 📍 ' + esc(cut(r['Location'] || 'Not stated', 60)) + ' · 🧭 ' + esc(cut(r['Work Arrangement'] || 'Not stated', 50)) + '\n'
    + '💰 ' + esc(pay) + '\n'
    + '✅ ' + esc(cut(r['Reasons for Match'], 230)) + '\n'
    + '⚠️ ' + esc(cut(concern, 170));
  if (/Possible Duplicate/.test(flags)) t += '\n⚠️ <b>Possible Duplicate – Needs Review</b>' + (r['Duplicate Of'] ? ' (of ' + esc(r['Duplicate Of']) + ')' : '');
  if (/Naukri profile outdated/.test(flags)) t += '\n⚠️ Naukri profile outdated, update before applying';
  t += '\n<i>' + esc(cut(r['Source'], 40)) + ' · ID: ' + esc(r['Opportunity ID']) + '</i>';
  if (opts.statusLine) t += '\n\n' + opts.statusLine;
  return t;
}
function blankAudit(ts, today) {
  return { kind: 'audit', 'Timestamp': ts, 'IST Date': today, 'Event': '', 'Actor': 'system', 'Opportunity or App ID': '', 'Lane': '', 'Old Status': '', 'New Status': '', 'Callback ID': '', 'Telegram Message ID': '', 'Idempotency Key': '', 'Result': '', 'Detail': '' };
}
function auditState(auditIn) {
  const st = {}, digest = {};
  let lastReconcileTotal = null;
  auditIn.forEach(function (a) {
    if (!a || !a['Event']) return;
    const ev = a['Event'], id = String(a['Opportunity or App ID'] || ''), d = String(a['IST Date'] || '');
    if (ev === 'SEND_INTENT') { st[id] = { state: 'intent', intentDate: d, intentTs: a['Timestamp'], alerted: false }; }
    else if (ev === 'SEND_OK' || ev === 'SEND_CONFIRMED') { (st[id] = st[id] || {}).state = 'ok'; }
    else if (ev === 'SEND_UNCERTAIN') { st[id] = st[id] || {}; st[id].state = 'uncertain'; st[id].uncertainTs = a['Timestamp']; }
    else if (ev === 'SEND_FAILED_DEFINITE') { (st[id] = st[id] || {}).state = 'failed'; }
    else if (ev === 'SEND_RELEASED') { (st[id] = st[id] || {}).state = 'released'; }
    else if (ev === 'UNCERTAIN_ALERT_SENT') { (st[id] = st[id] || {}).alerted = true; }
    else if (ev === 'DIGEST_INTENT') { let det = {}; try { det = JSON.parse(a['Detail']) || {}; } catch (e) { det = {}; } digest[d] = Object.assign(digest[d] || {}, { intent: true, ids: det.ids || [], detail: det }); }
    else if (ev === 'DIGEST_HEADER_SENT') { digest[d] = Object.assign(digest[d] || {}, { header: true }); }
    else if (ev === 'DIGEST_DONE') { digest[d] = Object.assign(digest[d] || {}, { done: true }); }
    else if (ev === 'RECONCILE_OK') { const m = String(a['Detail'] || '').match(/total=(\d+)/); if (m) lastReconcileTotal = Number(m[1]); }
  });
  return { st: st, digest: digest, lastReconcileTotal: lastReconcileTotal };
}
function slotsUsedOn(st, today) {
  let used = 0;
  Object.keys(st).forEach(function (id) { const s = st[id]; if (s.intentDate === today && (s.state === 'intent' || s.state === 'ok' || s.state === 'uncertain')) used++; });
  return used;
}
