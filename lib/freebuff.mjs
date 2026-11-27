// Freebuff runs on this computer (core freebuff-run.ts, 2026-11-25). A "Freebuff · <product> · pause|resume" run
// carries a ```glow-freebuff block in the prompt its owner's Glow phone signed: the product, the action and its
// campaigns (id and name). The runner checks the signature like any run's, then, with no Claude session:
//  - checks the block field by field, and that the signed prompt is a Freebuff run's ("Task: Freebuff · …"): anything
//    else fails the run, so a block quoted in another run neither acts nor reaches Claude Code;
//  - for each campaign: get_campaign; one renamed since the block was made, or not in the state the action needs
//    (pause: active; resume: paused), is left as it is and said; else pause_campaign or resume_campaign, then
//    get_campaign again to see it took.
// Through Freebuff's MCP server (POST https://freebuff.com/api/ads/mcp, JSON-RPC tools/call, stateless) and only these
// three tools: never update_campaign (a full replacement that can't carry an agentic campaign's goal), delete, create,
// submit, images, goal rules, team or test clicks. Budgets stay in Freebuff's console.
// Key: FREEBUFF_ADS_API_KEY in ~/.glow/ads.env (0600, read by lib/ads.mjs readAdsEnv), a key with the manage scope.
// It never leaves this computer; Glow's own Freebuff connection holds a read-only key.
import { readAdsEnv } from './ads.mjs';

export const FREEBUFF_BLOCK = 'glow-freebuff';
export const FREEBUFF_MCP = 'https://freebuff.com/api/ads/mcp';
/** The only tools this calls. */
const TOOLS = new Set(['get_campaign', 'pause_campaign', 'resume_campaign']);
const ACTIONS = { pause: { from: 'active', to: 'paused', tool: 'pause_campaign', done: 'paused' }, resume: { from: 'paused', to: 'active', tool: 'resume_campaign', done: 'resumed' } };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX = 10;
const TIMEOUT_MS = 30_000;

const nameOk = (x, max) => typeof x === 'string' && x.trim().length > 0 && x.length <= max && !/[\u0000-\u001f]/.test(x);
const clip = (x, n) => String(x ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** The run in a signed prompt: null when it has none, `{ error }` when it's malformed or not a Freebuff run's, else
 *  the run, checked field by field (nothing it doesn't know is kept). */
export function freebuffOf(prompt) {
  const m = new RegExp('```' + FREEBUFF_BLOCK + '\\n([\\s\\S]*?)\\n```').exec(String(prompt ?? ''));
  // A Freebuff run without its block never goes to Claude Code.
  if (!m) return String(prompt ?? '').startsWith('Task: Freebuff · ') ? { error: 'it has no Freebuff block' } : null;
  if (!String(prompt).startsWith('Task: Freebuff · ')) return { error: 'its Freebuff block isn’t in a Freebuff run' };
  if (String(prompt).split('```' + FREEBUFF_BLOCK).length !== 2) return { error: 'it has more than one Freebuff block' };
  let s;
  try {
    s = JSON.parse(m[1]);
  } catch {
    return { error: 'its Freebuff block isn’t JSON' };
  }
  if (s?.v !== 1 || !/^[A-Za-z0-9_-]{1,64}$/.test(s?.product?.id ?? '') || !nameOk(s.product.name, 80)) return { error: 'its Freebuff block names no product' };
  if (!Object.hasOwn(ACTIONS, String(s.action))) return { error: 'its Freebuff block neither pauses nor resumes' };
  if (!Array.isArray(s.campaigns) || !s.campaigns.length || s.campaigns.length > MAX) return { error: `its Freebuff block names 1 to ${MAX} campaigns` };
  const campaigns = [];
  for (const c of s.campaigns) {
    if (!UUID.test(c?.id ?? '') || !nameOk(c?.name, 120)) return { error: 'a campaign in its Freebuff block has no id or name' };
    if (!campaigns.some((x) => x.id === c.id)) campaigns.push({ id: c.id, name: c.name.trim() });
  }
  return { v: 1, product: { id: s.product.id, name: s.product.name.trim() }, action: s.action, campaigns };
}

/** One MCP tool's answer (its structured content), or throws with Freebuff's refusal code and words. A 429 or 5xx is
 *  tried once more after its Retry-After (at most 5 s). */
export async function freebuffTool(key, tool, args, { fetch: f = fetch } = {}) {
  if (!TOOLS.has(tool)) throw new Error(`${tool} isn’t a tool this runner calls`);
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    let res, raw;
    try {
      res = await f(FREEBUFF_MCP, {
        method: 'POST', signal: ctl.signal, redirect: 'manual',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
      });
      raw = await res.text();
    } finally {
      clearTimeout(t);
    }
    if ((res.status === 429 || res.status >= 500) && attempt === 0) {
      const after = Number(res.headers.get('retry-after') ?? 1);
      await new Promise((r) => setTimeout(r, Math.min(5, Number.isFinite(after) && after >= 0 ? after : 1) * 1000));
      continue;
    }
    if (res.status === 401) throw new Error('Freebuff refused the key in ~/.glow/ads.env (revoked, or not a live key)');
    if (!res.ok) throw new Error(`Freebuff said ${res.status}`);
    const json = raw.trimStart().startsWith('{') ? raw : raw.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('');
    const d = JSON.parse(json);
    const r = d?.result;
    if (d?.error) throw new Error(`Freebuff: ${clip(d.error.message, 200)}`);
    if (r?.isError) throw new Error(`Freebuff: ${clip(r.structuredContent?.message ? `${r.structuredContent.error}: ${r.structuredContent.message}` : r.content?.[0]?.text, 240)}`);
    if (r?.structuredContent && typeof r.structuredContent === 'object') return r.structuredContent;
    const text = r?.content?.map((c) => c.text ?? '').find((x) => x.includes('{')) ?? '';
    return text ? JSON.parse(text.slice(text.indexOf('{'))) : {};
  }
}

/** A run's campaigns, paused or resumed one after another: lines for its report, and whether all went. */
export async function applyFreebuff(runId, spec, { env = readAdsEnv(), fetch: f = fetch } = {}) {
  if (env?.error) return { ok: false, lines: [`Freebuff not changed: ${env.error}.`] };
  const key = env?.FREEBUFF_ADS_API_KEY;
  if (!key) return { ok: false, lines: ['Freebuff not changed: no FREEBUFF_ADS_API_KEY in ~/.glow/ads.env (a Freebuff key with the manage scope).'] };
  const a = ACTIONS[spec.action];
  const lines = [];
  let ok = true;
  for (const c of spec.campaigns) {
    const label = `${c.name} (Freebuff)`;
    try {
      const now = (await freebuffTool(key, 'get_campaign', { campaignId: c.id }, { fetch: f }))?.campaign;
      if (!now) throw new Error('Freebuff doesn’t know it');
      if (clip(now.name, 120) !== c.name) {
        ok = false;
        lines.push(`✗ ${label}: not changed, it’s called “${clip(now.name, 80)}” now. Run it again from Glow.`);
        continue;
      }
      if (now.status === a.to) {
        lines.push(`✓ ${label}: already ${a.to}.`);
        continue;
      }
      if (now.status !== a.from) {
        ok = false;
        lines.push(`✗ ${label}: not changed, it’s ${clip(now.status, 30).replace(/_/g, ' ')}; only ${a.from === 'active' ? 'a live campaign is paused' : 'a paused campaign is resumed'}.`);
        continue;
      }
      await freebuffTool(key, a.tool, spec.action === 'pause' ? { campaignId: c.id, reasonCode: 'other', reasonNote: `Paused from Glow (run ${clip(runId, 40)})` } : { campaignId: c.id }, { fetch: f });
      const after = (await freebuffTool(key, 'get_campaign', { campaignId: c.id }, { fetch: f }))?.campaign;
      if (after?.status !== a.to) {
        ok = false;
        lines.push(`✗ ${label}: Freebuff took it, but it reads ${clip(after?.status ?? 'nothing', 30)} now.`);
        continue;
      }
      const why = spec.action === 'resume' && after.notServing ? ` (not serving yet: ${clip(after.notServing, 40).replace(/_/g, ' ')})` : '';
      lines.push(`✓ ${label}: ${a.done}${why}.`);
    } catch (e) {
      ok = false;
      lines.push(`✗ ${label}: ${clip(e?.message ?? e, 200)}`);
    }
  }
  return { ok, lines };
}
