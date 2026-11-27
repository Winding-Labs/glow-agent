// glow_seo: the skyscraper recipe's research (core glow-recipes pb_skyscraper; the owner, 2026-11-21: "fully agentic
// with DataForSEO … to find the demand"), a run's own calls to DataForSEO with the owner's account in ~/.glow/seo.env
// (0600: DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD; never shown). Four questions, nothing else:
//  - ideas:   searches that hold a seed (Labs keyword_suggestions, US English unless the market says), with volume and
//             KD (keyword_ideas returned off-topic rows on every SEO run that tried it, 2026-11-20)
//  - volume:  monthly volume, KD, intent and CPC for up to 50 searches (Labs keyword_overview)
//  - serp:    Google's top 10 (or 30) for one search: each result's position, host, URL path, title, plus "People also ask"
//  - ranks:   each host's strength (Backlinks bulk_ranks, 0–1000; under 200 small, 450+ strong) for up to 100 hosts
// Each call is reserved on two caps before it goes out, its real cost kept after: the run's (GLOW_SEO_RUN_USD, default
// $0.50, at most $1) and this computer's day across runs (GLOW_SEO_DAY_USD, default $3, at most $5), in
// ~/.cache/glow-seo/. Over either: refused, nothing called. The account is shared with every product agent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const API = 'https://api.dataforseo.com/v3';
/** What each call is reserved at (DataForSEO's prices on 2026-11-21, a little over). */
export const SEO_COST = { ideas: 0.03, volume: 0.025, serp: 0.003, serp30: 0.006, ranks: 0.04 };
export const SEO_RUN_USD = 0.5, SEO_RUN_MAX = 1, SEO_DAY_USD = 3, SEO_DAY_MAX = 5;
const TIMEOUT_MS = 45_000;

export const seoEnvFile = () => path.join(os.homedir(), '.glow', 'seo.env');
const ledgerDir = () => path.join(os.homedir(), '.cache', 'glow-seo');
const capOf = (v, d, max) => { const n = Number(v ?? d); return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : d; };

export const SEO_TOOL = {
  name: 'glow_seo',
  description: 'Search demand and Google results for this run’s product, from DataForSEO with the owner’s account (costs real money: a few tenths of a cent to 4 cents a call; this run may spend $0.50 in all, and each answer says what is left). action "ideas": searches that hold a seed (one seed a call), with volume and keyword difficulty. "volume": volume, difficulty (KD), intent and CPC for up to 50 searches. "serp": Google’s top 10 for one search (depth 30 to see the top 30): position, host, path, title, and People also ask. "ranks": each host’s strength, 0–1000 (under 200 small, 450+ strong), for up to 100 hosts. Ask once and reuse the answer; never loop over many seeds.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['action'],
    properties: {
      action: { type: 'string', enum: ['ideas', 'volume', 'serp', 'ranks'] },
      keyword: { type: 'string', description: 'ideas: the seed; serp: the search' },
      keywords: { type: 'array', items: { type: 'string' }, maxItems: 50, description: 'volume: up to 50 searches' },
      hosts: { type: 'array', items: { type: 'string' }, maxItems: 100, description: 'ranks: up to 100 hosts (example.com)' },
      depth: { type: 'number', enum: [10, 30], description: 'serp: 10 (default) or 30' },
      limit: { type: 'number', description: 'ideas: how many (≤ 100, default 50)' },
      location_code: { type: 'number', description: 'DataForSEO location (2840 = United States, default)' },
      language_code: { type: 'string', description: 'default en' },
    },
  },
};

/** The owner's DataForSEO login (KEY=value lines), or { error } when missing or readable by others. */
export function readSeoEnv(file = seoEnvFile()) {
  let st;
  try { st = fs.statSync(file); } catch { return { error: `no ${file}` }; }
  if (st.mode & 0o077) return { error: `${file} can be read by other users: chmod 600 it` };
  const env = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env.DATAFORSEO_LOGIN && env.DATAFORSEO_PASSWORD ? env : { error: `${file} has no DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD` };
}

/** The run's and the day's ledgers: { run, day } spent in dollars. */
function ledger(dir, run, day) {
  const read = (f) => { try { return Number(JSON.parse(fs.readFileSync(f, 'utf8')).usd) || 0; } catch { return 0; } };
  const files = { run: path.join(dir, `run-${String(run).replace(/[^\w-]/g, '_').slice(0, 80)}.json`), day: path.join(dir, `day-${day}.json`) };
  return {
    spent: { run: read(files.run), day: read(files.day) },
    add(usd) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      for (const f of Object.values(files)) fs.writeFileSync(f, JSON.stringify({ usd: read(f) + usd }), { mode: 0o600 });
    },
  };
}

const clean = (s, n = 120) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n);
const hostOf = (h) => clean(h, 200).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');

/** One question checked: { kind, path, body, cost } or { error }. */
export function seoAsk(a) {
  const loc = Number.isInteger(a?.location_code) ? a.location_code : 2840, lang = /^[a-z]{2}(-[a-z]{2})?$/i.test(a?.language_code ?? '') ? a.language_code : 'en';
  const kw = clean(a?.keyword, 120).toLowerCase();
  switch (a?.action) {
    case 'ideas':
      if (!kw) return { error: 'ideas needs a keyword (the seed)' };
      return { kind: 'ideas', cost: SEO_COST.ideas, path: '/dataforseo_labs/google/keyword_suggestions/live', body: [{ keyword: kw, location_code: loc, language_code: lang, limit: Math.max(1, Math.min(100, Math.round(a.limit ?? 50))), include_seed_keyword: true }] };
    case 'volume': {
      const ks = [...new Set((Array.isArray(a.keywords) ? a.keywords : []).map((k) => clean(k, 80).toLowerCase()).filter(Boolean))].slice(0, 50);
      if (!ks.length) return { error: 'volume needs keywords (1 to 50)' };
      return { kind: 'volume', cost: SEO_COST.volume, path: '/dataforseo_labs/google/keyword_overview/live', body: [{ keywords: ks, location_code: loc, language_code: lang }] };
    }
    case 'serp': {
      if (!kw) return { error: 'serp needs a keyword' };
      const depth = a.depth === 30 ? 30 : 10;
      return { kind: 'serp', cost: depth === 30 ? SEO_COST.serp30 : SEO_COST.serp, path: '/serp/google/organic/live/advanced', body: [{ keyword: kw, location_code: loc, language_code: lang, device: 'desktop', depth }] };
    }
    case 'ranks': {
      const hs = [...new Set((Array.isArray(a.hosts) ? a.hosts : []).map(hostOf).filter((h) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)))].slice(0, 100);
      if (!hs.length) return { error: 'ranks needs hosts (1 to 100, like example.com)' };
      return { kind: 'ranks', cost: SEO_COST.ranks, path: '/backlinks/bulk_ranks/live', body: [{ targets: hs, rank_scale: 'one_thousand' }] };
    }
    default:
      return { error: 'action: ideas, volume, serp or ranks' };
  }
}

/** DataForSEO's answer cut to what a plan needs. */
export function seoShape(kind, result) {
  const r = result ?? {};
  const kd = (x) => x?.keyword_properties?.keyword_difficulty ?? null;
  if (kind === 'ideas' || kind === 'volume') {
    return (r.items ?? []).slice(0, 100).map((x) => ({ keyword: x.keyword, volume: x.keyword_info?.search_volume ?? null, kd: kd(x), intent: x.search_intent_info?.main_intent ?? null, cpc: x.keyword_info?.cpc ?? null }));
  }
  if (kind === 'ranks') return (r.items ?? []).map((x) => ({ host: x.target, rank: x.rank ?? null }));
  const organic = [], paa = [];
  for (const i of r.items ?? []) {
    if (i.type === 'organic') {
      const m = /^https?:\/\/([^\s/›]+)(.*)$/i.exec(String(i.breadcrumb ?? ''));
      // No URL in the breadcrumb (Substack, LinkedIn posts): the item's own domain, unless it's Google's redirect.
      const own = [i.url, i.domain].map((u) => hostOf(u)).find((h) => h && !/(^|\.)google\.com$/.test(h)) ?? null;
      organic.push({ pos: i.rank_group, host: m ? m[1].toLowerCase().replace(/^www\./, '') : own, path: m ? m[2].split('›').map((s) => s.trim()).filter(Boolean).join('/') : null, title: clean(i.title, 140), date: i.timestamp ?? null });
    } else if (i.type === 'people_also_ask') for (const q of i.items ?? []) paa.push(clean(q.title, 140));
  }
  return { organic, people_also_ask: paa.slice(0, 10), note: 'Google hides result URLs behind redirects: host and path are its breadcrumb (a long path ends in "…").' };
}

/** The tool for one run: answers, or { ok: false, error }. `call` and `dir` are for tests. */
export function seoTool({ run, env = readSeoEnv, call = fetch, dir = ledgerDir(), now = () => new Date(), caps = process.env }) {
  return async (args) => {
    const ask = seoAsk(args);
    if (ask.error) return { ok: false, error: 'bad_ask', message: ask.error };
    const login = env();
    if (login.error) return { ok: false, error: 'no_login', message: `${login.error}: no DataForSEO on this computer; plan from Search Console and the pages you can read.` };
    const runCap = capOf(caps.GLOW_SEO_RUN_USD, SEO_RUN_USD, SEO_RUN_MAX), dayCap = capOf(caps.GLOW_SEO_DAY_USD, SEO_DAY_USD, SEO_DAY_MAX);
    const book = ledger(dir, run ?? 'no-run', now().toISOString().slice(0, 10));
    if (book.spent.run + ask.cost > runCap) return { ok: false, error: 'run_cap', message: `This run has spent $${book.spent.run.toFixed(3)} of its $${runCap.toFixed(2)}: plan with what you have.` };
    if (book.spent.day + ask.cost > dayCap) return { ok: false, error: 'day_cap', message: `This computer has spent $${book.spent.day.toFixed(3)} of today’s $${dayCap.toFixed(2)}: plan with what you have.` };
    book.add(ask.cost); // reserved before it goes out; the real cost replaces it below
    let res, j;
    try {
      res = await call(`${API}${ask.path}`, { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${login.DATAFORSEO_LOGIN}:${login.DATAFORSEO_PASSWORD}`).toString('base64')}`, 'content-type': 'application/json' }, body: JSON.stringify(ask.body), signal: AbortSignal.timeout(TIMEOUT_MS) });
      j = await res.json();
    } catch {
      return { ok: false, error: 'dataforseo_unreachable' };
    }
    const cost = Number(j?.cost);
    if (Number.isFinite(cost) && cost >= 0) book.add(cost - ask.cost);
    const t = j?.tasks?.[0];
    if (!res.ok || t?.status_code !== 20000) return { ok: false, error: 'dataforseo_refused', status: t?.status_code ?? res.status, message: clean(t?.status_message ?? j?.status_message, 200) };
    const left = Math.max(0, runCap - ledger(dir, run ?? 'no-run', now().toISOString().slice(0, 10)).spent.run);
    return { ok: true, action: ask.kind, cost_usd: Number.isFinite(cost) ? cost : ask.cost, run_left_usd: Math.round(left * 1000) / 1000, result: seoShape(ask.kind, t.result?.[0]) };
  };
}
