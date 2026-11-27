// Campaign changes (Glow core outreach.ts; the owner, 2026-11-21: "press Fix all, and have that be fixed … change the
// sequences, clone new things"). Glow's servers only read campaigns; a change goes out from here, in plain code, only
// from what the owner's Glow phone signed: each ```glow-campaign-change block in a run's prompt (a Fix all pack's
// "## Fix k" items). The runner checks each block again (provider, action, sizes) and applies it with the owner's keys
// in ~/.glow/outbound.env (0600: MOAB_GLOW_KEY, GIN_GLOW_KEY, INSTANTLY_API_KEY, HEYREACH_API_KEY, LEMLIST_API_KEY).
//
// What it can do, and nothing else:
//  - Moab and Gin (Glow campaigns API v1): POST /campaigns/:id/steps, /clone and /pause, each with a reason and an
//    idempotency key (the run and item), so a run picked up twice changes nothing twice. A rewrite goes to the
//    founder's approval in Moab and Gin; a clone starts as a draft.
//  - Instantly: rewrite the first sequence's steps (PATCH), duplicate as a paused copy with new steps, pause, raise a
//    daily limit (within core's step and cap).
//  - lemlist and HeyReach: pause.
// Never: resume, launch, delete, leads, inboxes, sending a message. A pack's other items run in Claude Code as before.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CAMPAIGN_CHANGE_BLOCK = 'glow-campaign-change';
const CAN = { moab: ['rewrite', 'clone', 'pause'], gin: ['rewrite', 'clone', 'pause'], instantly: ['rewrite', 'clone', 'pause', 'limit'], lemlist: ['pause'], heyreach: ['pause'] };
const LIMIT_STEP = 1.5;
const LIMIT_MAX = 200;
const V1 = { moab: 'https://moabcrm.com/api/glow/v1', gin: 'https://trygin.ai/api/glow/v1' };
const KEY = { moab: 'MOAB_GLOW_KEY', gin: 'GIN_GLOW_KEY', instantly: 'INSTANTLY_API_KEY', heyreach: 'HEYREACH_API_KEY', lemlist: 'LEMLIST_API_KEY' };
const TIMEOUT_MS = 30_000;
const ID = /^[A-Za-z0-9_.:-]{1,80}$/;

export const outboundEnvFile = () => path.join(os.homedir(), '.glow', 'outbound.env');

/** The owner's keys (KEY=value lines), or { error } when missing or readable by others. */
export function readOutboundEnv(file = outboundEnvFile()) {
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

/** One block's change, checked: { change } or { error }. */
export function checkChange(v) {
  if (!v || typeof v !== 'object') return { error: 'not a change' };
  const { provider, campaign_id: id, action } = v;
  if (!CAN[provider]) return { error: `${String(provider).slice(0, 20)} isn’t a campaign provider` };
  if (!CAN[provider].includes(action)) return { error: `${provider} can’t ${String(action).slice(0, 20)} here` };
  if (!ID.test(String(id ?? ''))) return { error: 'its campaign id isn’t one' };
  if (typeof v.reason !== 'string' || !v.reason.trim()) return { error: 'it says no reason' };
  const steps = v.steps;
  if (action === 'rewrite' && !(Array.isArray(steps) && steps.length)) return { error: 'a rewrite carries its steps' };
  if (steps !== undefined) {
    if (!Array.isArray(steps) || !steps.length || steps.length > 8) return { error: 'a sequence is 1 to 8 steps' };
    for (const s of steps) {
      if (typeof s?.body !== 'string' || !s.body.trim() || s.body.length > 3000) return { error: 'a step’s body is 1–3000 characters' };
      if (s.subject !== undefined && (typeof s.subject !== 'string' || s.subject.length > 200)) return { error: 'a step’s subject is at most 200 characters' };
      if (!Number.isFinite(s.day) || s.day < 0 || s.day > 90) return { error: 'a step’s day is 0–90' };
    }
  }
  if (action === 'limit' && !(Number.isInteger(v.limit) && v.limit > 0 && v.limit <= LIMIT_MAX)) return { error: `a daily limit is 1–${LIMIT_MAX}` };
  return {
    change: {
      provider, campaign_id: String(id), action, campaign: String(v.campaign ?? '').slice(0, 200), reason: v.reason.trim().slice(0, 400),
      ...(steps ? { steps: steps.map((s, i) => ({ id: String(s.id ?? i + 1).slice(0, 80), day: Math.round(s.day), kind: String(s.kind ?? 'email').slice(0, 30), ...(s.subject ? { subject: s.subject } : {}), body: s.body })) } : {}),
      ...(action === 'clone' && typeof v.name === 'string' && v.name.trim() ? { name: v.name.trim().slice(0, 120) } : {}),
      ...(action === 'clone' && typeof v.audience === 'string' && v.audience.trim() ? { audience: v.audience.trim().slice(0, 300) } : {}),
      ...(action === 'limit' ? { limit: v.limit } : {}),
    },
  };
}

const ITEM = /^## Fix \d+ \[([a-z0-9]{1,16})\]$/gm;
const BLOCK = new RegExp('```' + CAMPAIGN_CHANGE_BLOCK + '\\n([\\s\\S]*?)\\n```', 'g');

/**
 * A signed prompt's campaign changes and what's left for Claude Code: each "## Fix k" item (or the whole prompt, when
 * it has none) that carries a block is taken out; `rest` is null when nothing else is left to do.
 */
export function splitCampaigns(prompt) {
  const text = String(prompt ?? '');
  if (!text.includes('```' + CAMPAIGN_CHANGE_BLOCK)) return null;
  const heads = [...text.matchAll(ITEM)];
  const parts = heads.length
    ? heads.map((h, k) => ({ item: h[1], start: h.index, text: text.slice(h.index, heads[k + 1]?.index ?? text.length) }))
    : [{ item: 'run', start: 0, text }];
  const changes = [];
  const kept = [];
  for (const p of parts) {
    const blocks = [...p.text.matchAll(BLOCK)];
    if (!blocks.length) {
      kept.push(p.text);
      continue;
    }
    for (const [n, b] of blocks.entries()) {
      let v;
      try {
        v = JSON.parse(b[1]);
      } catch {
        changes.push({ item: p.item, n, error: 'its change isn’t JSON' });
        continue;
      }
      const c = checkChange(v);
      changes.push({ item: p.item, n, ...c });
    }
  }
  const head = heads.length ? text.slice(0, heads[0].index) : '';
  return { changes, rest: kept.length ? [head.trim(), ...kept.map((x) => x.trim())].filter(Boolean).join('\n\n') : null };
}

const call = async (f, url, init) => {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await f(url, { ...init, signal: ctl.signal });
    const body = await r.text();
    let json = null;
    try {
      json = body ? JSON.parse(body) : null;
    } catch {}
    if (!r.ok) throw new Error(`${new URL(url).host} said ${r.status}${json?.error?.message || json?.message ? `: ${String(json.error?.message ?? json.message).slice(0, 160)}` : ''}`);
    return json;
  } finally {
    clearTimeout(t);
  }
};

/** Instantly's sequence from Glow's steps: each step's delay is the days since the one before. */
const instantlySequence = (steps) => [{ steps: steps.map((s, i) => ({ type: 'email', delay: i ? Math.max(0, s.day - steps[i - 1].day) : 0, variants: [{ subject: s.subject ?? '', body: s.body }] })) }];

/** One checked change, applied; returns a line saying what happened. `key` makes a write happen once. */
export async function applyChange(c, { env, key, fetch: f = fetch }) {
  const token = env?.[KEY[c.provider]];
  if (!token) throw new Error(`no ${KEY[c.provider]} in ${outboundEnvFile()}`);
  const id = encodeURIComponent(c.campaign_id);
  const json = (method, body, headers) => ({ method, headers: { 'content-type': 'application/json', accept: 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  if (V1[c.provider]) {
    const auth = { authorization: `Bearer ${token}` };
    const base = `${V1[c.provider]}/campaigns/${id}`;
    const common = { reason: c.reason, idempotency_key: key };
    if (c.action === 'rewrite') {
      const r = await call(f, `${base}/steps`, json('POST', { ...common, steps: c.steps }, auth));
      return `rewrote its ${c.steps.length} steps${r?.needs_approval ? ' (waiting for your approval in ' + (c.provider === 'moab' ? 'Moab' : 'Gin') + ')' : ''}`;
    }
    if (c.action === 'clone') {
      const r = await call(f, `${base}/clone`, json('POST', { ...common, ...(c.name ? { name: c.name } : {}), ...(c.audience ? { audience: c.audience } : {}), ...(c.steps ? { steps: c.steps } : {}) }, auth));
      return `made a draft copy${r?.campaign?.name ? ` “${String(r.campaign.name).slice(0, 80)}”` : ''}; it sends nothing until you turn it on`;
    }
    await call(f, `${base}/pause`, json('POST', common, auth));
    return 'paused it';
  }
  if (c.provider === 'instantly') {
    const auth = { authorization: `Bearer ${token}` };
    const base = `https://api.instantly.ai/api/v2/campaigns/${id}`;
    if (c.action === 'rewrite') {
      await call(f, base, json('PATCH', { sequences: instantlySequence(c.steps) }, auth));
      return `rewrote its ${c.steps.length} steps`;
    }
    if (c.action === 'clone') {
      const copy = await call(f, `${base}/duplicate`, json('POST', { name: c.name ?? `${c.campaign} · Glow test` }, auth));
      if (copy?.id && c.steps) await call(f, `https://api.instantly.ai/api/v2/campaigns/${encodeURIComponent(copy.id)}`, json('PATCH', { sequences: instantlySequence(c.steps) }, auth));
      return 'made a copy (Instantly keeps copies as drafts); it sends nothing until you turn it on';
    }
    if (c.action === 'limit') {
      const now = await call(f, base, { method: 'GET', headers: { ...auth, accept: 'application/json' } });
      const was = Number(now?.daily_limit) || 0;
      if (now?.status !== 1) throw new Error('it isn’t active: only a live campaign’s limit is raised');
      if (was && c.limit > Math.ceil(was * LIMIT_STEP)) throw new Error(`${c.limit} a day is more than ${LIMIT_STEP}× its ${was}`);
      if (c.limit <= was) return `left it at ${was} a day (already at or past ${c.limit})`;
      await call(f, base, json('PATCH', { daily_limit: c.limit }, auth));
      return `raised its daily limit from ${was || '?'} to ${c.limit}`;
    }
    await call(f, `${base}/pause`, json('POST', {}, auth));
    return 'paused it';
  }
  if (c.provider === 'lemlist') {
    await call(f, `https://api.lemlist.com/api/campaigns/${id}/pause`, json('POST', undefined, { authorization: `Basic ${Buffer.from(`:${token}`).toString('base64')}` }));
    return 'paused it';
  }
  if (c.provider === 'heyreach') {
    await call(f, `https://api.heyreach.io/api/public/campaign/Pause?campaignId=${id}`, json('POST', undefined, { 'X-API-KEY': token }));
    return 'paused it';
  }
  throw new Error(`${c.provider} isn’t a campaign provider`);
}

/** Every change of a run, one after another: lines for its report, and whether all went. */
export async function applyCampaigns(runId, changes, { env = readOutboundEnv(), fetch: f = fetch } = {}) {
  const lines = [];
  let ok = true;
  if (env?.error) return { ok: false, lines: [`Campaign changes not made: ${env.error}.`] };
  for (const x of changes) {
    const label = x.change ? `${x.change.campaign || x.change.campaign_id} (${x.change.provider})` : `Fix ${x.item}`;
    if (x.error) {
      ok = false;
      lines.push(`✗ ${label}: not made, ${x.error}.`);
      continue;
    }
    try {
      lines.push(`✓ ${label}: ${await applyChange(x.change, { env, key: `${runId}:${x.item}:${x.n}`, fetch: f })}. Why: ${x.change.reason}`);
    } catch (e) {
      ok = false;
      lines.push(`✗ ${label}: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }
  return { ok, lines };
}
