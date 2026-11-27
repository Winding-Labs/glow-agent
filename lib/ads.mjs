// Ad schedules on this computer (core ad-schedule.ts; the owner, 2026-11-15: "do it directly through Google Ads and Meta
// Ads … set the schedule once and then only change the schedule"). An "Ad schedule · <product> · <week>" run carries a
// product's week as a ```glow-ad-schedule block in the prompt its owner's Glow phone signed. The runner checks that
// signature like any run's, then, with no Claude session:
//  - keeps the schedule (~/.glow/ad-schedules.json, the newest per product) and sets today's figure at once;
//  - every Pacific day after, once, sets that day's figure (runner.mjs: adsTick), until a newer schedule replaces it.
// Setting a figure: read the product's accounts (Google Ads campaigns with their budgets; Meta campaigns with their own
// daily budget, else their ad sets'), keep the live ones that are the product's by name (core adScheduleAccounts), and
// set them to Glow's split of the day (core ad-day dayPlan, GET /api/v1/agent/ads: the figure split over the lanes that
// can spend by the weekly decision, money from a lane that can't moved to the rest, Meta's daily limits shared across
// products, the month's pace), never past the signed figure; without Glow's plan, the live budgets scaled to the figure
// as they're split now. None under $1. A $0 day pauses them (and remembers which); the next day above $0 starts those
// again first. Nothing else is touched: no ads, targeting, bids, lifetime budgets, or a budget a campaign of someone
// else's shares. (Until 2026-11-18 the runner also cut by the month's pace, held rises to double a day and under Meta's
// daily limit, and kept half of each lane's split by roles read from names: layers that only shrank.)
// Since 2026-11-17 (the ads review: one writer, a change log, guardrails), before it writes:
//  - Glow's facts (GET /api/v1/agent/ads, core AdRunnerFacts): each product's day, holds that stop a product (an outage:
//    its live lanes pause, and start again once it clears), owner decisions on outside changes, and accounts Glow knows
//    can't spend. None of these can raise a total past the signed week.
//  - Its own read of each account's health: a Meta account that isn't active or is disabled, a Google account that
//    isn't enabled, has no approved billing or showed no ad in 3 days is left out (nothing there counted or written).
//  - A budget someone else changed since this runner set it is left as it is (reported, and posted as an outside change)
//    until the owner adopts it (it stays as they set it) or reverts it (the runner sets it back).
//  - A permanent refusal (an account that can't be managed, a missing permission) waits for the next day, not the hour.
//  - Every change it makes, and each outside change it sees, goes back to Glow (POST /api/v1/agent/ad-changes).
// Keys: the owner's own, in ~/.glow/ads.env (0600): GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET,
// GOOGLE_ADS_DEVELOPER_TOKEN, GOOGLE_ADS_OAUTH_REFRESH_TOKEN, GOOGLE_ADS_MANAGER_ACCOUNT_ID (the login-customer-id
// when a schedule names none), META_RUNNER_TOKEN (the runner's own Meta system user, glow-runner) or else
// META_ADS_TOKEN (ads_management). They never leave this computer; Glow holds none.
import fs from 'node:fs';
import path from 'node:path';
import { dir, writeFileAtomic } from './core.mjs';

export const AD_SCHEDULE_BLOCK = 'glow-ad-schedule';
/** core AD_BUDGET_MAX: the most a product's day can be (USD). */
const DAY_MAX = 250;
const TZ = 'America/Los_Angeles';
const GOOGLE = 'https://googleads.googleapis.com/v23';
const GRAPH = 'https://graph.facebook.com/v24.0';
/** Meta's account_status for an account that can't spend: disabled, pending closure, closed. */
const META_SHUT = new Set([2, 100, 101]);
/** The least a live campaign or ad set is set to (cents). */
export const MIN_CENTS = 100;
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export const schedulesFile = () => path.join(dir(), 'ad-schedules.json');
export const adsEnvFile = () => path.join(dir(), 'ads.env');

const nameOk = (x) => typeof x === 'string' && x.trim().length > 0 && x.length <= 80 && !/[\u0000-\u001f]/.test(x);
const usd = (cents) => `$${(cents / 100).toFixed(2)}`;

/** The schedule in a signed prompt: null when it has none, `{ error }` when it's malformed, else the schedule, checked
 *  field by field (nothing it doesn't know is kept). */
export function scheduleOf(prompt) {
  const m = new RegExp('```' + AD_SCHEDULE_BLOCK + '\\n([\\s\\S]*?)\\n```').exec(String(prompt ?? ''));
  if (!m) return null;
  let s;
  try {
    s = JSON.parse(m[1]);
  } catch {
    return { error: 'its schedule isn’t JSON' };
  }
  if (s?.v !== 1 || !/^[A-Za-z0-9_-]{1,64}$/.test(s?.product?.id ?? '') || !nameOk(s.product.name)) return { error: 'its schedule names no product' };
  if (!Array.isArray(s.week) || s.week.length !== 7 || !s.week.every((x) => Number.isInteger(x) && x >= 0 && x <= DAY_MAX)) return { error: `its week isn’t seven whole dollars from $0 to $${DAY_MAX}` };
  if (s.tz !== TZ) return { error: 'its days aren’t in Pacific time' };
  if (!Array.isArray(s.accounts) || s.accounts.length > 80) return { error: 'its accounts aren’t a list' };
  const accounts = [];
  for (const a of s.accounts) {
    const google = a?.network === 'google';
    if (!google && a?.network !== 'meta') return { error: 'an account is neither Google Ads nor Meta' };
    if (!(google ? /^\d{6,12}$/ : /^act_\d{5,20}$/).test(a.id ?? '') || (a.login !== undefined && !(google && /^\d{6,12}$/.test(a.login)))) return { error: 'an account id isn’t one' };
    const mine = a.mine === null ? null : Array.isArray(a.mine) && a.mine.length <= 20 && a.mine.every(nameOk) ? a.mine : undefined;
    const others = Array.isArray(a.others) && a.others.length <= 200 && a.others.every(nameOk) ? a.others : undefined;
    if (mine === undefined || !others || (mine && !mine.length)) return { error: 'an account doesn’t say which campaigns are the product’s' };
    accounts.push({ network: a.network, id: a.id, ...(a.login ? { login: a.login } : {}), ...(nameOk(a.label) ? { label: a.label } : {}), mine, others, ...(a.own === true ? { own: true } : {}) });
  }
  const names = Array.isArray(s.names) && s.names.length <= 200 && s.names.every(nameOk) ? s.names : [];
  return { v: 1, product: { id: s.product.id, name: s.product.name.trim() }, week: s.week, tz: TZ, accounts, names };
}

/** The Pacific date at `at` and its day of the week, Monday 0. */
export function adDay(at = Date.now()) {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
  return { date, k: (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7 };
}

/** "Zest | Search" starts with "Zest"; "Zestful" doesn't. */
const startsWith = (name, prefix) => {
  const n = String(name).trim().toLowerCase();
  const p = String(prefix).trim().toLowerCase();
  return !!p && n.startsWith(p) && !/[a-z0-9]/.test(n.charAt(p.length));
};
/** A campaign is the product's: its name starts with one of `mine`, or (its own account) with no other product's. */
export const ownsCampaign = (account, name) => (account.mine ? account.mine.some((p) => startsWith(name, p)) : !account.others.some((p) => startsWith(name, p)));

/** Whole cents for `want` (cents each) scaled to add up to `cents`, none under MIN_CENTS; the cents left over go to the
 *  biggest remainders. */
function fit(want, cents) {
  const total = want.reduce((a, b) => a + b, 0);
  const exact = want.map((w) => (total > 0 ? (w * cents) / total : cents / want.length));
  const out = exact.map((x) => Math.max(MIN_CENTS, Math.floor(x)));
  let sum = out.reduce((a, b) => a + b, 0);
  // The $1 floors can pass it: take it back from the biggest.
  while (sum > cents) {
    const k = out.indexOf(Math.max(...out));
    const d = Math.min(sum - cents, out[k] - MIN_CENTS);
    if (d <= 0) break;
    out[k] -= d;
    sum -= d;
  }
  for (const k of [...exact.keys()].sort((a, b) => (exact[b] - Math.floor(exact[b])) - (exact[a] - Math.floor(exact[a])))) {
    if (sum >= cents) break;
    out[k]++;
    sum++;
  }
  return out;
}

/** The day's budgets (cents, `to`) for a product's live items, adding up to at most `target` dollars: Glow's plan (core
 *  dayPlan: lane id → cents) where it names an item, the item's budget now where it doesn't (`back` after a revert), all
 *  scaled down to the figure only past it, since Glow may place less on purpose (a lane that can't spend, Meta's daily
 *  limit, the month's pace). Without Glow's plan, the live budgets scaled to the figure as they're split now. None under
 *  MIN_CENTS. `{ error }` when there's nothing to set or too little for each to get MIN_CENTS. Pure. */
export function dayBudgets(items, target, plan = null) {
  const cents = Math.round(target * 100);
  if (!items.length) return { error: 'no_live' };
  if (cents < MIN_CENTS * items.length) return { error: 'too_little' };
  const want = items.map((x) => (plan && Number.isFinite(plan[x.id]) ? plan[x.id] : x.back ?? x.cents));
  const total = want.reduce((a, b) => a + b, 0);
  if (!plan && total <= 0) return { error: 'no_live' };
  const to = plan && total <= cents ? want.map((w) => Math.max(MIN_CENTS, Math.round(w))) : fit(want, cents);
  return { items: items.map((x, i) => ({ ...x, to: to[i] })), cents: to.reduce((a, b) => a + b, 0) };
}

// ---------- keys ----------

/** ~/.glow/ads.env as a map, or `{ error }`: missing, or readable by others (it holds keys that spend). */
export function readAdsEnv(file = adsEnvFile()) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return { error: `no ${file}` };
  }
  if (st.mode & 0o077) return { error: `${file} can be read by other users: chmod 600 it` };
  const env = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}
const googleKeys = (env) => {
  const k = { client_id: env.GOOGLE_ADS_CLIENT_ID, client_secret: env.GOOGLE_ADS_CLIENT_SECRET, developer: env.GOOGLE_ADS_DEVELOPER_TOKEN, refresh: env.GOOGLE_ADS_OAUTH_REFRESH_TOKEN || env.GOOGLE_ADS_REFRESH_TOKEN, login: (env.GOOGLE_ADS_MANAGER_ACCOUNT_ID || '').replace(/-/g, '') };
  return k.client_id && k.client_secret && k.developer && k.refresh ? k : null;
};

// ---------- the networks ----------

const TIMEOUT_MS = 45_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Graph's rate-limit codes: wait and try again (a few times). */
const META_BUSY = new Set([4, 17, 32, 613, 80000, 80004]);

function google(keys, f) {
  let token = null;
  const auth = async () => {
    if (token) return token;
    const r = await f('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(TIMEOUT_MS),
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: keys.client_id, client_secret: keys.client_secret, refresh_token: keys.refresh }),
    });
    const j = await r.json().catch(() => ({}));
    if (!j.access_token) throw new Error(`Google sign-in failed (${j.error ?? r.status})`);
    return (token = j.access_token);
  };
  const call = async (account, pathPart, body) => {
    const login = account.login || keys.login;
    const r = await f(`${GOOGLE}/customers/${account.id}/${pathPart}`, {
      method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS), body: JSON.stringify(body),
      headers: { authorization: `Bearer ${await auth()}`, 'developer-token': keys.developer, 'content-type': 'application/json', ...(login ? { 'login-customer-id': login } : {}) },
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Google Ads ${r.status}: ${String(j?.error?.details?.[0]?.errors?.[0]?.message ?? j?.error?.message ?? 'error').slice(0, 200)}`);
    return j;
  };
  return {
    /** The account's status, its billing and impressions over the 3 days to today (none back: none shown). GAQL has no
     *  LAST_3_DAYS: until 2026-11-18 that query failed, so an account that showed nothing still took a share. */
    async health(account, now = Date.now()) {
      const to = adDay(now).date, from = adDay(now - 2 * 86_400_000).date;
      const [who] = (await call(account, 'googleAds:search', { query: 'SELECT customer.status FROM customer' })).results ?? [];
      const bills = (await call(account, 'googleAds:search', { query: 'SELECT billing_setup.status FROM billing_setup' }).catch(() => null))?.results ?? null;
      const seen = (await call(account, 'googleAds:search', { query: `SELECT metrics.impressions FROM customer WHERE segments.date BETWEEN '${from}' AND '${to}'` }).catch(() => null))?.results ?? null;
      return {
        status: who?.customer?.status,
        billing: bills === null ? undefined : bills.some((b) => b.billingSetup?.status === 'APPROVED') ? 'APPROVED' : bills[0]?.billingSetup?.status ?? 'none',
        impressions: seen === null ? undefined : seen.reduce((a, r) => a + Number(r.metrics?.impressions ?? 0), 0),
      };
    },
    /** Every enabled campaign with its budget, grouped by budget (a shared one once). */
    async read(account) {
      const q = "SELECT campaign.resource_name, campaign.name, campaign.status, campaign.serving_status, campaign_budget.resource_name, campaign_budget.amount_micros, campaign_budget.period, campaign_budget.explicitly_shared FROM campaign WHERE campaign.status = 'ENABLED'";
      const rows = [];
      let pageToken;
      do {
        const j = await call(account, 'googleAds:search', { query: q, ...(pageToken ? { pageToken } : {}) });
        rows.push(...(j.results ?? []));
        pageToken = j.nextPageToken;
      } while (pageToken);
      return rows.map((x) => ({
        campaign: x.campaign.resourceName, name: x.campaign.name, live: x.campaign.servingStatus === 'SERVING', budget: x.campaignBudget?.resourceName,
        cents: Math.round(Number(x.campaignBudget?.amountMicros ?? 0) / 10_000), daily: !x.campaignBudget?.period || x.campaignBudget.period === 'DAILY', shared: !!x.campaignBudget?.explicitlyShared,
      }));
    },
    setBudgets: (account, items) => call(account, 'campaignBudgets:mutate', {
      operations: items.map((x) => ({ update: { resourceName: x.id, amountMicros: String(x.to * 10_000) }, updateMask: 'amountMicros' })),
    }),
    setStatus: (account, campaigns, status) => call(account, 'campaigns:mutate', {
      operations: campaigns.map((c) => ({ update: { resourceName: c, status }, updateMask: 'status' })),
    }),
  };
}

function meta(token, f) {
  const call = async (url, init = {}) => {
    for (let n = 0; ; n++) {
      const r = await f(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
      const j = await r.json().catch(() => ({}));
      if (r.ok && !j.error) return j;
      if (META_BUSY.has(Number(j?.error?.code)) && n < 3) {
        await sleep([20_000, 60_000, 120_000][n]);
        continue;
      }
      throw new Error(`Meta ${r.status}: ${String(j?.error?.error_user_msg || j?.error?.message || 'error').slice(0, 200)}`);
    }
  };
  const post = (id, fields) => call(`${GRAPH}/${id}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) });
  return {
    /** The account's status and spend cap (core AccountFacts' Meta part). */
    health: (account) => call(`${GRAPH}/${account.id}?${new URLSearchParams({ fields: 'account_status,disable_reason,spend_cap,amount_spent' })}`),
    /** Every active campaign with its ad sets, in one read (paged). A closed or disabled account is an error, so its
     *  campaigns (still ACTIVE to the API) take no share of the day: 2026-11-17 the closed act_577017521517325, still a
     *  source in Glow, took ePlan's and Dozer's day and left their live lanes at $1. */
    async read(account) {
      const st = Number((await call(`${GRAPH}/${account.id}?fields=account_status`)).account_status);
      if (META_SHUT.has(st)) throw new Error(`closed or disabled (account_status ${st})`);
      const fields = 'id,name,effective_status,daily_budget,lifetime_budget,start_time,stop_time,adsets.limit(100){id,name,effective_status,daily_budget,lifetime_budget,start_time,end_time}';
      let url = `${GRAPH}/${account.id}/campaigns?${new URLSearchParams({ fields, effective_status: '["ACTIVE"]', limit: '100' })}`;
      const out = [];
      for (let page = 0; url && page < 20; page++) {
        const j = await call(url);
        out.push(...(j.data ?? []));
        url = j.paging?.next ? (() => {
          const u = new URL(j.paging.next);
          u.searchParams.delete('access_token');
          return u.host === 'graph.facebook.com' ? u.toString() : null;
        })() : null;
      }
      return out;
    },
    setBudget: (id, cents) => post(id, { daily_budget: String(cents) }),
    setStatus: (id, status) => post(id, { status }),
  };
}

/** Is a Meta campaign or ad set running now (started, not ended)? */
const runningNow = (x, now, end = 'end_time') => (!x.start_time || Date.parse(x.start_time) <= now) && (!x[end] || Date.parse(x[end]) > now);

/** The live items of an account a product owns: Google budgets (one per budget, never one a live campaign of anyone
 *  else's shares), Meta campaign budgets or else ad set budgets. `skipped`: what it left alone and why. */
export function itemsOf(network, account, rows, now = Date.now()) {
  const items = [];
  const skipped = [];
  if (network === 'google') {
    const byBudget = new Map();
    for (const r of rows) if (r.live && r.budget) byBudget.set(r.budget, [...(byBudget.get(r.budget) ?? []), r]);
    for (const [budget, cs] of byBudget) {
      const mine = cs.filter((c) => ownsCampaign(account, c.name));
      if (!mine.length) continue;
      if (mine.length < cs.length) skipped.push(`${mine[0].name}: its budget is shared with ${cs.length - mine.length} campaign${cs.length - mine.length === 1 ? '' : 's'} of another product`);
      else if (!mine[0].daily) skipped.push(`${mine[0].name}: not a daily budget`);
      else if (mine[0].cents > 0) items.push({ network, account: account.id, id: budget, kind: 'budget', name: mine.map((c) => c.name).join(' + '), cents: mine[0].cents, campaigns: mine.map((c) => c.campaign) });
    }
    return { items, skipped };
  }
  for (const c of rows) {
    if (c.effective_status !== 'ACTIVE' || !runningNow(c, now, 'stop_time') || !ownsCampaign(account, c.name)) continue;
    const sets = c.adsets?.data ?? [];
    if (Number(c.daily_budget) > 0) {
      // A campaign's own budget counts while one of its ad sets runs (one that ended or starts later spends nothing).
      if (sets.length && !sets.some((s) => s.effective_status === 'ACTIVE' && runningNow(s, now))) continue;
      items.push({ network, account: account.id, id: c.id, campaign_id: c.id, kind: 'campaign', name: c.name, cents: Number(c.daily_budget) });
      continue;
    }
    if (Number(c.lifetime_budget) > 0) {
      skipped.push(`${c.name}: a lifetime budget`);
      continue;
    }
    for (const s of sets) {
      if (s.effective_status !== 'ACTIVE' || !runningNow(s, now)) continue;
      if (Number(s.daily_budget) > 0) items.push({ network, account: account.id, id: s.id, campaign_id: c.id, kind: 'adset', name: `${c.name} › ${s.name}`, cents: Number(s.daily_budget) });
      else if (Number(s.lifetime_budget) > 0) skipped.push(`${c.name} › ${s.name}: a lifetime budget`);
    }
  }
  return { items, skipped };
}

/** The live campaigns of a shared account that name no product at all (`names`): nobody's schedule counts them. */
export function unnamedOf(network, rows, names, now = Date.now()) {
  if (!names.length) return [];
  const live = network === 'google' ? rows.filter((r) => r.live) : rows.filter((c) => c.effective_status === 'ACTIVE' && runningNow(c, now, 'stop_time'));
  return [...new Set(live.map((c) => c.name).filter((n) => !names.some((p) => startsWith(n, p))))];
}

// ---------- kept schedules ----------

export function readSchedules(file = schedulesFile()) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return s?.v === 1 && s.products && typeof s.products === 'object' ? s : { v: 1, products: {} };
  } catch {
    return { v: 1, products: {} };
  }
}
export const writeSchedules = (state, file = schedulesFile()) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileAtomic(file, `${JSON.stringify(state, null, 1)}\n`, 0o600);
};
/** A signed schedule kept for its product (the newest replaces the one before, what it paused stays to start again). */
export function keepSchedule(state, schedule, run, at = Date.now()) {
  const was = state.products[schedule.product.id];
  state.products[schedule.product.id] = { schedule, run, at, ...(was?.paused?.length ? { paused: was.paused } : {}) };
  return state;
}
/** The kept schedules not yet set today (Pacific), nor tried in the last hour; and any whose hold (Glow's facts: an
 *  outage) started or cleared since it was last set. */
export const dueSchedules = (state, now = Date.now(), facts = null) => Object.values(state.products)
  .filter((p) => (p.applied?.date !== adDay(now).date && !(p.tried && now - p.tried < 3_600_000)) || (!!facts && !!facts.holds?.[p.schedule.product.id] !== !!p.hold));

// ---------- setting a day ----------

// ---------- before a write ----------

/** Why an account can't spend now, from its own read (null: it can). */
export function unhealthy(network, h) {
  if (!h) return null;
  if (network === 'meta') {
    const st = Number(h.account_status);
    if (st && st !== 1 && st !== 201) return `its Meta account isn't active (status ${st}${st === 9 ? ', a payment is past due' : st === 101 ? ', closed' : ''})`;
    if (Number(h.disable_reason) > 0) return `Meta disabled it (reason ${h.disable_reason})`;
    const cap = Number(h.spend_cap) || 0;
    if (cap > 0 && Number(h.amount_spent) >= cap * 0.95) return 'it has reached its spend cap';
    return null;
  }
  if (h.status && h.status !== 'ENABLED') return `its Google Ads account is ${String(h.status).toLowerCase()}`;
  if (h.billing && h.billing !== 'APPROVED') return h.billing === 'none' ? 'its Google Ads account has no billing set up' : `its Google Ads billing is ${String(h.billing).toLowerCase()}`;
  return null;
}

/** A refusal that an hour won't change: an account that can't be managed, a missing permission, a dead token. */
export const permanent = (message) => /ineligible|not eligible|permission|not authorized|PERMISSION_DENIED|CUSTOMER_NOT_ENABLED|AUTHORIZATION_ERROR|\(#(10|200|190|100)\)|Meta 40[13]|Google Ads 40[13]/i.test(String(message ?? ''));

const changeOf = (product, x, field, before, after, actor, reason) => ({
  node_id: product, network: x.network, account: x.network === 'google' ? String(x.account) : x.account, object_id: String(x.id).slice(0, 120), object_name: String(x.name ?? '').slice(0, 200),
  field, before: before === null || before === undefined ? null : String(before), after: after === null || after === undefined ? null : String(after), actor, reason: String(reason).slice(0, 300),
});

/**
 * Sets today's figure (Pacific) for each kept product in `ids` (state.products), reading each account once. Writes
 * only when `write`; `state` is updated in place (applied, paused, tried, set, adopted, hold, outside). Returns a report
 * per product: { id, name, ok, code?, lines, changes } (changes: what it did and saw, for POST /agent/ad-changes).
 * `env` is ads.env's map; `facts` Glow's (core AdRunnerFacts, null: none); `fetch` and `now` are for the tests.
 */
export async function setToday(state, ids, { env, facts = null, fetch: f = fetch, now = Date.now(), write = true } = {}) {
  const { date, k } = adDay(now);
  const products = ids.map((id) => state.products[id]).filter(Boolean);
  const gKeys = env && !env.error ? googleKeys(env) : null;
  const mToken = env && !env.error ? env.META_RUNNER_TOKEN || env.META_ADS_TOKEN : null;
  const g = gKeys ? google(gKeys, f) : null;
  const m = mToken ? meta(mToken, f) : null;
  const reports = [];
  // Start again what a $0 day or a cleared hold paused, before anything is read (never while a hold is on).
  for (const p of products) {
    const id = p.schedule.product.id;
    const held = !!facts?.holds?.[id];
    if (held || !(p.schedule.week[k] > 0) || !p.paused?.length || !write) continue;
    const left = [];
    for (const x of p.paused) {
      try {
        if (x.network === 'google' && g) await g.setStatus({ id: x.account, login: x.login }, [x.id], 'ENABLED');
        else if (x.network === 'meta' && m) await m.setStatus(x.id, 'ACTIVE');
        else {
          left.push(x);
          continue;
        }
        (p.started ??= []).push(changeOf(id, x, 'status', 'PAUSED', x.network === 'google' ? 'ENABLED' : 'ACTIVE', 'runner', x.why === 'outage' ? 'The outage hold cleared: started again what it paused.' : 'Started again after a $0 day.'));
      } catch {
        left.push(x);
      }
    }
    p.paused = left;
    if (!held) delete p.hold;
  }
  const reads = new Map();
  const readOnce = (network, account) => {
    const key = `${network}:${account.id}`;
    if (!reads.has(key)) {
      const api = network === 'google' ? g : m;
      reads.set(key, Promise.all([api.read(account), api.health(account, now).catch(() => null)]).then(([rows, health]) => ({ rows, health }), (e) => ({ error: e.message })));
    }
    return reads.get(key);
  };
  for (const p of products) {
    const s = p.schedule;
    const hold = facts?.holds?.[s.product.id] ?? null;
    const signed = s.week[k];
    // Glow's day for the product (core dayPlan); its figure can only lower the signed one.
    const glow = facts?.plan?.[s.product.id] ?? null;
    const target = hold ? 0 : glow ? Math.min(signed, Math.floor(glow.usd)) : signed;
    const lines = [`${s.product.name} · ${DAYS[k]} ${date}: $${target} (week: ${DAYS.map((d, j) => `${d.slice(0, 3)} $${s.week[j]}`).join(', ')})`];
    if (hold) lines.push(`Held by Glow: ${hold.why} Its live lanes pause until that clears, then start again.`);
    else if (glow && target < signed) lines.push(`Glow's budget for today is $${target}, under the signed $${signed}.`);
    if (!hold && glow?.short) lines.push(`Glow: ${glow.short}`);
    const changes = [...(p.started ?? [])];
    delete p.started;
    const need = new Set(s.accounts.map((a) => a.network));
    const missing = [...need].filter((n) => (n === 'google' ? !g : !m));
    if (missing.length === need.size && need.size) {
      p.tried = now;
      reports.push({ id: s.product.id, name: s.product.name, ok: false, code: 'ads_keys', lines: [...lines, `No ${missing.map((n) => (n === 'google' ? 'Google Ads' : 'Meta')).join(' or ')} keys here: ${env?.error ?? `add them to ${adsEnvFile()}`}.`], changes });
      continue;
    }
    const items = [];
    const skipped = [];
    const failed = [];
    const unnamed = new Set();
    const left = [];
    for (const a of s.accounts) {
      if (a.network === 'google' ? !g : !m) continue;
      const r = await readOnce(a.network, a);
      if (r.error && /closed or disabled/.test(r.error)) {
        left.push(`${a.label ?? a.id} (${r.error})`);
        continue;
      }
      if (r.error) {
        // An account Glow lists that these keys can't reach matters only if the product has campaigns there.
        if (a.mine === null) failed.push(`${a.label ?? a.id}: ${r.error}`);
        continue;
      }
      const got = itemsOf(a.network, a, r.rows, now);
      // An account that can't spend: nothing there counts or is written (its own read, then what Glow knows).
      const why = unhealthy(a.network, r.health) ?? (a.network === 'google' && got.items.length && r.health?.impressions === 0 ? 'it showed no ad in 3 days' : null) ?? facts?.blocked?.[`${a.network}:${a.id}`] ?? null;
      if (why && got.items.length) {
        left.push(`${a.label ?? a.id} (${why})`);
        continue;
      }
      items.push(...got.items.map((x) => ({ ...x, login: a.login, label: a.label ?? a.id })));
      skipped.push(...got.skipped);
      // Its own account that others share: what runs there under no product's name isn't anyone's, so say it.
      if (a.mine && a.own) for (const n of unnamedOf(a.network, r.rows, s.names ?? [], now)) unnamed.add(`${n} (${a.label ?? a.id})`);
    }
    if (missing.length) lines.push(`No ${missing.map((n) => (n === 'google' ? 'Google Ads' : 'Meta')).join(' or ')} keys here, so those accounts were left as they are.`);
    if (left.length) lines.push(`Left out, nothing counted or set there: ${left.join('; ')}.`);
    const before = items.reduce((a, x) => a + x.cents, 0);
    if (target === 0) {
      // Off today (or held): pause every live one, and remember them to start again.
      const paused = [];
      for (const x of items) {
        try {
          if (write) {
            if (x.network === 'google') await g.setStatus({ id: x.account, login: x.login }, x.campaigns, 'PAUSED');
            else await m.setStatus(x.id, 'PAUSED');
          }
          for (const id of x.network === 'google' ? x.campaigns : [x.id]) paused.push({ network: x.network, account: x.account, ...(x.login ? { login: x.login } : {}), id, ...(hold ? { why: 'outage' } : {}) });
          changes.push(changeOf(s.product.id, x, 'status', x.network === 'google' ? 'ENABLED' : 'ACTIVE', 'PAUSED', 'runner', hold ? `Outage hold: ${hold.why}` : 'A $0 day in the signed week.'));
          lines.push(`Paused ${x.label} · ${x.name} (${usd(x.cents)} a day)`);
        } catch (e) {
          failed.push(`${x.name}: ${e.message}`);
        }
      }
      if (write) {
        p.paused = [...(p.paused ?? []), ...paused];
        if (hold) p.hold = hold.since;
      }
      if (!items.length) lines.push('Nothing was running.');
    } else {
      // A budget someone else changed since this runner set it is left as it is until the owner decides (Glow's
      // facts): adopt keeps it as they set it, revert sets it back (Glow's plan, else what the runner had set).
      const outside = (p.outside ??= {});
      const adopted = (p.adopted ??= {});
      const fixed = [];
      for (const x of items) {
        const mine = p.set?.[x.id];
        const decision = facts?.decisions?.[x.id];
        const seenAt = outside[x.id]?.at ?? 0;
        const decided = decision && decision.at * 1000 >= seenAt ? decision.action : null;
        if (adopted[x.id] === x.cents && decided !== 'revert') {
          fixed.push(x);
          continue;
        }
        if (mine !== undefined && mine !== x.cents && decided !== 'revert') {
          if (decided === 'adopt') {
            if (write) adopted[x.id] = x.cents;
            delete outside[x.id];
            fixed.push(x);
            continue;
          }
          if (!outside[x.id] || outside[x.id].cents !== x.cents) {
            changes.push(changeOf(s.product.id, x, 'daily_budget', mine, x.cents, 'external', 'Seen by the runner: changed since it set it. Left as it is until the owner adopts or reverts it.'));
            if (write) outside[x.id] = { cents: x.cents, at: now };
          }
          fixed.push(x);
          lines.push(`Left as it is (changed outside the runner: ${usd(mine)} → ${usd(x.cents)}; adopt or revert it in Glow): ${x.label} · ${x.name}`);
          continue;
        }
        if (decided === 'revert') {
          if (mine !== undefined) x.back = mine;
          delete outside[x.id];
          delete adopted[x.id];
        }
      }
      const free = items.filter((x) => !fixed.includes(x));
      const fixedCents = fixed.reduce((a, x) => a + x.cents, 0);
      const room = target * 100 - fixedCents;
      const plan = fixed.length && free.length && room < MIN_CENTS * free.length ? { error: 'taken' } : dayBudgets(free, Math.max(0, room) / 100, glow?.lanes ?? null);
      if (plan.error === 'taken') lines.push(`The lanes changed outside the runner already take ${usd(fixedCents)} of the $${target}, so the rest were left as they are.`);
      else if (plan.error === 'no_live') lines.push(fixed.length ? 'Every live lane was changed outside the runner, so nothing changed.' : `No live campaign with a daily budget is ${s.product.name}'s in its accounts, so nothing changed.`);
      else if (plan.error === 'too_little') failed.push(`$${target} is less than $1 for each of its ${free.length} live campaigns and ad sets`);
      else {
        const google = new Map(), set = {};
        const done = (x) => {
          set[x.id] = x.to;
          if (x.to !== x.cents) changes.push(changeOf(s.product.id, x, 'daily_budget', x.cents, x.to, 'runner', `The signed week's ${DAYS[k]} figure, $${target}, ${glow ? 'split by Glow over the lanes that can spend' : 'split as the live budgets were'}.`));
        };
        for (const x of fixed) set[x.id] = adopted[x.id] ?? p.set?.[x.id];
        for (const x of plan.items) {
          if (x.to === x.cents) {
            done(x);
            continue;
          }
          if (x.network === 'google') google.set(x.account, [...(google.get(x.account) ?? []), x]);
          else {
            try {
              if (write) await m.setBudget(x.id, x.to);
              done(x);
              lines.push(`${x.label} · ${x.name}: ${usd(x.cents)} → ${usd(x.to)}`);
            } catch (e) {
              failed.push(`${x.name}: ${e.message}`);
            }
          }
        }
        for (const xs of google.values()) {
          try {
            if (write) await g.setBudgets({ id: xs[0].account, login: xs[0].login }, xs);
            xs.forEach(done);
            for (const x of xs) lines.push(`${x.label} · ${x.name}: ${usd(x.cents)} → ${usd(x.to)}`);
          } catch (e) {
            failed.push(`${xs.map((x) => x.name).join(', ')}: ${e.message}`);
          }
        }
        if (write) p.set = set;
        if (!glow) lines.push("Glow's split for today couldn't be read, so the live budgets were scaled to the figure as they're split now.");
        const total = plan.cents + fixedCents;
        const n = `${items.length} live campaign${items.length === 1 ? '' : 's'} and ad sets`;
        lines.push(`Total ${usd(before)} → ${usd(total)} a day over ${n}${plan.items.every((x) => x.to === x.cents) ? ' (already there)' : ''}.`);
      }
    }
    if (changes.some((c) => c.field === 'status' && c.after !== 'PAUSED')) lines.push(`Started again ${changes.filter((c) => c.field === 'status' && c.after !== 'PAUSED').length} paused before.`);
    if (skipped.length) lines.push(`Left as they are: ${skipped.join('; ')}.`);
    if (unnamed.size) lines.push(`Live under no product's name, so no schedule counts them (name a campaign after its product, "${s.product.name} | …"): ${[...unnamed].join('; ')}.`);
    if (failed.length) lines.push(`Turned down: ${failed.join('; ')}.`);
    // A refusal an hour won't change waits for tomorrow; anything else is tried again within the hour.
    const lasting = failed.length > 0 && failed.every(permanent);
    if (write) {
      if (failed.length && !lasting) p.tried = now;
      else {
        p.applied = { date, cents: target * 100, at: now, ...(lasting ? { refused: true } : {}) };
        delete p.tried;
      }
      if (!hold) delete p.hold;
    }
    reports.push({ id: s.product.id, name: s.product.name, ok: !failed.length, ...(failed.length ? { code: lasting ? 'ads_refused' : 'ads_failed' } : {}), lines, changes });
  }
  return reports;
}
