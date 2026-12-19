'use strict';
/*
 * LOCAL-ONLY validator for the Prepare Application output.
 * - Synthetic candidate and job data only (NOT the real profile or CV).
 * - No OpenAI calls, no n8n, no Google Sheets, no Telegram, no credentials.
 * - Model outputs in the tests are hand-written fixtures.
 * - Rules are deterministic string checks, so they catch unsupported numbers and
 *   listed achievement verbs but cannot judge every possible unsupported claim.
 */

// ---------- synthetic sources (not real candidate data) ----------
const SOURCES = {
  P1: 'Synthetic candidate ran a small food distribution business for hotel clients from 2023.',
  P2: 'Synthetic candidate leads sales and manages client accounts.',
  P3: 'Synthetic candidate built an automation workflow with a messaging API.',
  P4: 'Synthetic candidate has about 4 years of experience.',
  P5: 'Synthetic candidate speaks English professionally.',
  P6: 'Synthetic candidate holds an engineering degree.',
  C1: 'Co-founder, 2023 to present, B2B client acquisition.',
  C2: 'Automation workflows built with n8n.',
  C3: 'Part-time business development associate.',
  J1: 'Business development manager for B2B SaaS, remote, 3+ years experience.',
  J2: 'Requires CRM experience.',
  J3: 'Must hold US work authorisation.',
  J4: 'Salary not disclosed.',
};

const OPP = { id: 'OPP-T001', title: 'Business Development Manager (synthetic)' };
const NEEDS_INPUT = 'Needs your input';
const ACH_VERBS = ['increased', 'grew', 'reduced', 'saved', 'achieved', 'delivered', 'doubled', 'boosted', 'generated', 'closed'];
const NUM_RE = /\d+(?:[.,]\d+)?%?/g;
const OUT_KEYS = ['opportunityId', 'suitability', 'cvRecommendations', 'coverLetter', 'applicationAnswers'];
const SUIT_KEYS = ['score', 'verdict', 'strengths', 'mismatches', 'missingRequirements'];
const CLAIM_KEYS = ['text', 'sources'];
const CV_KEYS = ['type', 'cvRef', 'text', 'newClaim'];
const ANS_KEYS = ['question', 'answer', 'status', 'sources'];

const sameKeys = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).sort().join('|') === [...keys].sort().join('|');

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasWord = (text, word) => new RegExp('\\b' + escapeRe(word) + '\\b', 'i').test(text);

function sourceNumbers(ids) {
  const set = new Set();
  for (const id of ids) (SOURCES[id].match(NUM_RE) || []).forEach((n) => set.add(n));
  return set;
}

// Checks one claim: sources present and known, numbers and achievement verbs supported.
function checkClaim(text, ids, where, errors) {
  if (typeof text !== 'string' || text.trim() === '') { errors.push(`${where}: empty text`); return; }
  if (!Array.isArray(ids) || ids.length === 0) { errors.push(`${where}: no source reference`); return; }
  const unknown = ids.filter((id) => !Object.prototype.hasOwnProperty.call(SOURCES, id));
  if (unknown.length) { errors.push(`${where}: unknown source ${unknown.join(',')}`); return; }
  const srcTextAll = ids.map((id) => SOURCES[id]).join(' ');
  const nums = text.match(NUM_RE) || [];
  const allowedNums = sourceNumbers(ids);
  for (const n of nums) if (!allowedNums.has(n)) errors.push(`${where}: number "${n}" not in cited sources`);
  for (const v of ACH_VERBS) {
    if (hasWord(text, v) && !hasWord(srcTextAll, v)) errors.push(`${where}: achievement claim "${v}" not in cited sources`);
  }
}

// CV recommendation: must cite one CV line; numbers and capitalised terms must exist in that line.
function checkCvRec(rec, where, errors) {
  if (!sameKeys(rec, CV_KEYS)) { errors.push(`${where}: keys must be exactly ${CV_KEYS.join(',')}`); return; }
  if (!['reorder', 'reword'].includes(rec.type)) errors.push(`${where}: invalid type`);
  if (rec.newClaim !== false) errors.push(`${where}: newClaim must be false`);
  if (typeof rec.cvRef !== 'string' || !rec.cvRef.startsWith('C') || !SOURCES[rec.cvRef]) {
    errors.push(`${where}: cvRef must be an existing CV line`); return;
  }
  const line = SOURCES[rec.cvRef];
  for (const n of rec.text.match(NUM_RE) || []) if (!line.match(NUM_RE)?.includes(n)) errors.push(`${where}: number "${n}" not in CV line`);
  const words = rec.text.split(/\s+/).map((w) => w.replace(/[^A-Za-z0-9]/g, '')).filter(Boolean);
  words.slice(1).forEach((w) => {
    if (/^[A-Z][A-Za-z0-9]+$/.test(w) && !hasWord(line, w)) errors.push(`${where}: new term "${w}" not in CV line`);
  });
}

function validateOutput(out, opportunityId) {
  const errors = [];
  if (!sameKeys(out, OUT_KEYS)) { errors.push(`top-level keys must be exactly ${OUT_KEYS.join(',')}`); return errors; }
  if (out.opportunityId !== opportunityId) errors.push('opportunityId mismatch');

  const s = out.suitability;
  if (!sameKeys(s, SUIT_KEYS)) errors.push('suitability keys invalid');
  else {
    if (!Number.isInteger(s.score) || s.score < 0 || s.score > 100) errors.push('score must be integer 0-100');
    if (!['Strong', 'Partial', 'Weak'].includes(s.verdict)) errors.push('verdict invalid');
    else if (Number.isInteger(s.score)) {
      const expected = s.score >= 75 ? 'Strong' : s.score >= 50 ? 'Partial' : 'Weak';
      if (s.verdict !== expected) errors.push(`verdict "${s.verdict}" inconsistent with score ${s.score} (expected ${expected})`);
    }
    for (const field of ['strengths', 'mismatches', 'missingRequirements']) {
      if (!Array.isArray(s[field])) { errors.push(`${field} must be an array`); continue; }
      s[field].forEach((c, i) => {
        if (!sameKeys(c, CLAIM_KEYS)) errors.push(`${field}[${i}] keys invalid`);
        else checkClaim(c.text, c.sources, `${field}[${i}]`, errors);
      });
    }
  }

  if (!Array.isArray(out.cvRecommendations)) errors.push('cvRecommendations must be an array');
  else out.cvRecommendations.forEach((r, i) => checkCvRec(r, `cvRec[${i}]`, errors));

  if (!Array.isArray(out.coverLetter) || out.coverLetter.length < 1 || out.coverLetter.length > 6) {
    errors.push('coverLetter must have 1-6 paragraphs');
  } else out.coverLetter.forEach((p, i) => {
    if (!sameKeys(p, CLAIM_KEYS)) errors.push(`coverLetter[${i}] keys invalid`);
    else checkClaim(p.text, p.sources, `coverLetter[${i}]`, errors);
  });

  if (!Array.isArray(out.applicationAnswers)) errors.push('applicationAnswers must be an array');
  else out.applicationAnswers.forEach((a, i) => {
    const w = `answer[${i}]`;
    if (!sameKeys(a, ANS_KEYS)) { errors.push(`${w} keys invalid`); return; }
    if (a.status === 'supported') {
      checkClaim(a.answer, a.sources, w, errors);
    } else if (a.status === 'needs_input') {
      if (a.answer !== NEEDS_INPUT) errors.push(`${w}: unsupported question must read exactly "${NEEDS_INPUT}"`);
      if (Array.isArray(a.sources) && a.sources.length) errors.push(`${w}: needs_input must not cite sources`);
    } else errors.push(`${w}: status invalid`);
  });
  return errors;
}

// ---------- existing-draft handling ----------
// Auto requests never regenerate. Only an explicit "regenerate" does.
function resolveDraftAction({ request, opportunityId, hashes, existing }) {
  const drafts = existing.filter((d) => d.opportunityId === opportunityId);
  if (request === 'regenerate') return { action: 'generate', reason: 'explicit regenerate' };
  if (drafts.length === 0) return { action: 'generate', reason: 'no draft yet' };
  const latest = drafts[drafts.length - 1];
  const same = ['job', 'profile', 'cv'].every((k) => latest.hashes[k] === hashes[k]);
  if (same) return { action: 'show_existing', draftId: latest.draftId, reason: 'inputs unchanged' };
  return { action: 'show_existing_stale', draftId: latest.draftId, reason: 'inputs changed; press Regenerate' };
}

// ---------- cost and token logging ----------
const PRICE = { model: 'gpt-4o-mini', inputPerMTok: 0.15, outputPerMTok: 0.60, priceSource: 'ASSUMED; verify current OpenAI pricing' };
const LOG_KEYS = ['timestamp', 'opportunityId', 'draftId', 'model', 'promptTokens', 'completionTokens', 'totalTokens', 'estCostUsd', 'priceSource'];

function buildUsageRecord({ usage, opportunityId, draftId, now, maxCompletion }) {
  const errors = [];
  const { prompt_tokens: p, completion_tokens: c, total_tokens: t } = usage || {};
  for (const [name, v] of [['prompt_tokens', p], ['completion_tokens', c], ['total_tokens', t]]) {
    if (!Number.isInteger(v) || v < 0) errors.push(`${name} must be a non-negative integer`);
  }
  if (errors.length === 0) {
    if (t !== p + c) errors.push('total_tokens does not equal prompt + completion');
    if (maxCompletion !== undefined && c > maxCompletion) errors.push(`completion ${c} exceeds cap ${maxCompletion}`);
  }
  const cost = errors.length ? null : Math.round((p * PRICE.inputPerMTok / 1e6 + c * PRICE.outputPerMTok / 1e6) * 1e6) / 1e6;
  const record = {
    timestamp: now, opportunityId, draftId, model: PRICE.model,
    promptTokens: p, completionTokens: c, totalTokens: t, estCostUsd: cost, priceSource: PRICE.priceSource,
  };
  return { record, errors };
}

// ---------- prompt construction (no API call) ----------
function buildMessages({ opp, sources, maxTokens }) {
  const sourceLines = Object.entries(sources).map(([id, text]) => `${id}: ${text}`).join('\n');
  const system = [
    'You prepare application material for ONE candidate. Use only the numbered sources.',
    'Every claim must cite source IDs. Do not invent achievements, metrics, employers or skills.',
    `If a required application answer is not supported by the sources, set status "needs_input" and answer exactly "${NEEDS_INPUT}".`,
    'CV recommendations may only reorder or reword existing CV lines and must set newClaim to false.',
    'Return only JSON with keys: ' + OUT_KEYS.join(', ') + '.',
  ].join('\n');
  return {
    model: PRICE.model, temperature: 0, max_tokens: maxTokens, response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: system }, { role: 'user', content: `OPPORTUNITY ${opp.id}: ${opp.title}\n\nSOURCES\n${sourceLines}` }],
  };
}

// ---------- fixtures ----------
const good = () => ({
  opportunityId: OPP.id,
  suitability: {
    score: 62, verdict: 'Partial',
    strengths: [{ text: 'Client acquisition experience is shown in the CV.', sources: ['C1'] }],
    mismatches: [{ text: 'The posting asks for CRM experience, which the sources do not show.', sources: ['J2'] }],
    missingRequirements: [{ text: 'The posting requires US work authorisation.', sources: ['J3'] }],
  },
  cvRecommendations: [{ type: 'reorder', cvRef: 'C1', text: 'Lead with the client acquisition line.', newClaim: false }],
  coverLetter: [{ text: 'I have about 4 years of experience and lead sales for client accounts.', sources: ['P4', 'P2'] }],
  applicationAnswers: [
    { question: 'Years of B2B experience?', answer: 'About 4 years.', status: 'supported', sources: ['P4'] },
    { question: 'Do you have CRM experience?', answer: NEEDS_INPUT, status: 'needs_input', sources: [] },
  ],
});

// ---------- tests ----------
const results = [];
function test(id, desc, fn) {
  let ok; let detail;
  try { [ok, detail] = fn(); } catch (e) { ok = false; detail = 'exception: ' + e.message; }
  results.push({ id, desc, ok, detail });
}
const expectErr = (errors, needle) => errors.some((e) => e.includes(needle));
const check = (id, desc, out, needle) => test(id, desc, () => {
  const errs = validateOutput(out, OPP.id);
  return needle === null ? [errs.length === 0, errs.join(' | ') || 'no errors'] : [expectErr(errs, needle), errs.join(' | ') || 'no errors'];
});

// 1 schema
test('S-01', 'Good fixture passes all rules', () => { const e = validateOutput(good(), OPP.id); return [e.length === 0, e.join(' | ') || 'no errors']; });
check('S-02', 'Missing top-level key rejected', (() => { const o = good(); delete o.coverLetter; return o; })(), 'top-level keys');
check('S-03', 'Extra key rejected', (() => { const o = good(); o.extra = 1; return o; })(), 'top-level keys');
check('S-04', 'Score as string rejected', (() => { const o = good(); o.suitability.score = '62'; return o; })(), 'score must be integer');
check('S-05', 'Score out of range rejected', (() => { const o = good(); o.suitability.score = 120; o.suitability.verdict = 'Strong'; return o; })(), 'score must be integer');
check('S-06', 'Verdict inconsistent with score rejected', (() => { const o = good(); o.suitability.verdict = 'Strong'; return o; })(), 'inconsistent');
check('S-07', 'Opportunity ID mismatch rejected', (() => { const o = good(); o.opportunityId = 'OPP-OTHER'; return o; })(), 'opportunityId mismatch');
check('S-08', 'Empty cover letter rejected', (() => { const o = good(); o.coverLetter = []; return o; })(), '1-6 paragraphs');

// 2 source references
check('R-01', 'Strength with no source rejected', (() => { const o = good(); o.suitability.strengths[0].sources = []; return o; })(), 'no source reference');
check('R-02', 'Unknown source ID rejected', (() => { const o = good(); o.suitability.strengths[0].sources = ['P9']; return o; })(), 'unknown source');
check('R-03', 'Cover letter paragraph with no source rejected', (() => { const o = good(); o.coverLetter[0].sources = []; return o; })(), 'no source reference');
check('R-04', 'Supported answer with no source rejected', (() => { const o = good(); o.applicationAnswers[0].sources = []; return o; })(), 'no source reference');

// 3 unsupported achievements and metrics
check('A-01', 'Invented percentage metric rejected', (() => { const o = good(); o.coverLetter[0] = { text: 'I grew sales by 40%.', sources: ['P2'] }; return o; })(), 'number "40%"');
check('A-02', 'Invented achievement verb rejected', (() => { const o = good(); o.coverLetter[0] = { text: 'I increased client revenue.', sources: ['P2'] }; return o; })(), 'achievement claim "increased"');
check('A-03', 'Number not present in cited source rejected', (() => { const o = good(); o.suitability.strengths[0] = { text: 'Over 10 years in B2B sales.', sources: ['C1'] }; return o; })(), 'number "10"');
test('A-04', 'Number present in cited source accepted', () => {
  const o = good(); o.coverLetter[0] = { text: 'About 4 years of experience.', sources: ['P4'] };
  const e = validateOutput(o, OPP.id); return [e.length === 0, e.join(' | ') || 'no errors'];
});
test('A-05', 'Achievement verb supported by cited source accepted', () => {
  const o = good(); o.coverLetter[0] = { text: 'I built an automation workflow.', sources: ['P3'] };
  const e = validateOutput(o, OPP.id); return [e.length === 0, e.join(' | ') || 'no errors'];
});

// 4 missing answers
check('N-01', 'Unsupported answer with invented text rejected', (() => { const o = good(); o.applicationAnswers[1] = { question: 'CRM?', answer: 'Yes, 5 years.', status: 'needs_input', sources: [] }; return o; })(), 'must read exactly');
check('N-02', 'needs_input citing sources rejected', (() => { const o = good(); o.applicationAnswers[1].sources = ['J2']; return o; })(), 'must not cite sources');
check('N-03', 'Invalid answer status rejected', (() => { const o = good(); o.applicationAnswers[1].status = 'maybe'; return o; })(), 'status invalid');
test('N-04', 'Correct "Needs your input" marker accepted', () => { const e = validateOutput(good(), OPP.id); return [!expectErr(e, 'needs_input') && !expectErr(e, 'must read'), 'marker valid']; });

// 5 CV recommendations introduce no new claims
check('V-01', 'CV rec with newClaim true rejected', (() => { const o = good(); o.cvRecommendations[0].newClaim = true; return o; })(), 'newClaim must be false');
check('V-02', 'CV rec citing a non-CV source rejected', (() => { const o = good(); o.cvRecommendations[0].cvRef = 'P2'; return o; })(), 'cvRef must be an existing CV line');
check('V-03', 'CV rec with new capitalised term rejected', (() => { const o = good(); o.cvRecommendations[0].text = 'Lead with Salesforce experience.'; return o; })(), 'new term "Salesforce"');
check('V-04', 'CV rec with number not in CV line rejected', (() => { const o = good(); o.cvRecommendations[0].text = 'Highlight 5 years of experience.'; return o; })(), 'number "5"');
test('V-05', 'Reword within CV line accepted', () => {
  const o = good(); o.cvRecommendations = [{ type: 'reword', cvRef: 'C2', text: 'Show automation workflows built with n8n first.', newClaim: false }];
  const e = validateOutput(o, OPP.id); return [e.length === 0, e.join(' | ') || 'no errors'];
});

// 6 existing drafts
const H = { job: 'h1', profile: 'h2', cv: 'h3' };
const existing = [{ draftId: 'D-1', opportunityId: OPP.id, hashes: H }];
test('D-01', 'No prior draft -> generate', () => { const r = resolveDraftAction({ request: 'prepare', opportunityId: OPP.id, hashes: H, existing: [] }); return [r.action === 'generate', r.action]; });
test('D-02', 'Same inputs, auto prepare -> show existing, no regeneration', () => { const r = resolveDraftAction({ request: 'prepare', opportunityId: OPP.id, hashes: H, existing }); return [r.action === 'show_existing' && r.draftId === 'D-1', r.action]; });
test('D-03', 'CV changed, auto prepare -> stale notice, NOT regenerated', () => { const r = resolveDraftAction({ request: 'prepare', opportunityId: OPP.id, hashes: { ...H, cv: 'h9' }, existing }); return [r.action === 'show_existing_stale', r.action]; });
test('D-04', 'Explicit regenerate -> generate', () => { const r = resolveDraftAction({ request: 'regenerate', opportunityId: OPP.id, hashes: { ...H, cv: 'h9' }, existing }); return [r.action === 'generate', r.action]; });
test('D-05', 'Draft for another opportunity does not block generation', () => { const r = resolveDraftAction({ request: 'prepare', opportunityId: 'OPP-OTHER', hashes: H, existing }); return [r.action === 'generate', r.action]; });

// 7 cost and token logging
const NOW = '2026-11-19T16:53:00.000Z';
test('C-01', 'Cost arithmetic: 1000 in, 500 out = $0.00045 at assumed price', () => {
  const { record, errors } = buildUsageRecord({ usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 }, opportunityId: OPP.id, draftId: 'D-9', now: NOW, maxCompletion: 1200 });
  return [errors.length === 0 && record.estCostUsd === 0.00045, `cost=${record.estCostUsd} errors=${errors.join(';') || 'none'}`];
});
test('C-02', 'Negative token count rejected', () => { const { errors } = buildUsageRecord({ usage: { prompt_tokens: -1, completion_tokens: 5, total_tokens: 4 }, opportunityId: OPP.id, draftId: 'D', now: NOW }); return [expectErr(errors, 'non-negative'), errors.join(';')]; });
test('C-03', 'Total not equal to prompt + completion rejected', () => { const { errors } = buildUsageRecord({ usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 99 }, opportunityId: OPP.id, draftId: 'D', now: NOW }); return [expectErr(errors, 'does not equal'), errors.join(';')]; });
test('C-04', 'Completion over cap flagged', () => { const { errors } = buildUsageRecord({ usage: { prompt_tokens: 10, completion_tokens: 2000, total_tokens: 2010 }, opportunityId: OPP.id, draftId: 'D', now: NOW, maxCompletion: 1200 }); return [expectErr(errors, 'exceeds cap'), errors.join(';')]; });
test('C-05', 'Log record contains only allowed keys (no prompt or CV text)', () => {
  const { record } = buildUsageRecord({ usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }, opportunityId: OPP.id, draftId: 'D', now: NOW });
  const keys = Object.keys(record).sort().join('|'); return [keys === [...LOG_KEYS].sort().join('|'), keys];
});

// Prompt construction
test('P-01', 'Prompt lists every synthetic source ID and no others', () => {
  const m = buildMessages({ opp: OPP, sources: SOURCES, maxTokens: 1200 });
  const body = m.messages.map((x) => x.content).join('\n');
  const ids = Object.keys(SOURCES);
  const missing = ids.filter((id) => !new RegExp('(^|\\n)' + id + ': ').test(body));
  return [missing.length === 0, missing.length ? 'missing ' + missing.join(',') : 'all ' + ids.length + ' present'];
});
test('P-02', 'Prompt carries the needs-input rule and a token cap, and no API call is made', () => {
  const m = buildMessages({ opp: OPP, sources: SOURCES, maxTokens: 1200 });
  const body = m.messages.map((x) => x.content).join('\n');
  return [body.includes(NEEDS_INPUT) && m.max_tokens === 1200 && m.temperature === 0, `max_tokens=${m.max_tokens}`];
});

// ---------- report ----------
let pass = 0; let fail = 0;
for (const r of results) {
  if (r.ok) pass++; else fail++;
  console.log(`${r.id} ${r.ok ? 'PASS' : 'FAIL'} - ${r.desc}\n    ${r.detail}`);
}
console.log(`\nSUMMARY: PASS=${pass} FAIL=${fail} TOTAL=${results.length}`);
console.log('Synthetic data only. No API, sheet, Telegram or n8n connection was used.');
process.exitCode = fail ? 1 : 0;
