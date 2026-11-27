// Campaign changes on the runner (lib/outbound.mjs): sending. Only signed blocks a provider can do go out, each once
// (an idempotency key per run and item); a pack's other items stay for Claude Code; a bad block is refused, not guessed.
import { expect, test } from 'bun:test';
// @ts-expect-error plain JS
import { applyCampaigns, splitCampaigns } from '../lib/outbound.mjs';

const block = (x: unknown) => '```glow-campaign-change\n' + JSON.stringify(x) + '\n```';
const rewrite = { provider: 'moab', campaign_id: 'ag_1', campaign: 'CTOs', action: 'rewrite', steps: [{ id: 's1', day: 0, kind: 'email', subject: 'Quick one', body: 'Hi {{first_name}}' }], reason: '2 of 400' };

test('a pack: campaign items applied in code, the rest left for Claude Code, bad blocks refused', async () => {
  const prompt = ['Fix these.', '## Fix 1 [a1]', block(rewrite), '## Fix 2 [b2]', 'Rewrite the pricing page.', '## Fix 3 [c3]', block({ ...rewrite, provider: 'heyreach', action: 'rewrite' }), '## Fix 4 [d4]', block({ ...rewrite, action: 'limit', limit: 900 })].join('\n');
  const split = splitCampaigns(prompt);
  expect(split.rest).toBe('Fix these.\n\n## Fix 2 [b2]\nRewrite the pricing page.');
  expect(split.changes.map((c: { error?: string }) => c.error ?? 'ok')).toEqual(['ok', 'heyreach can’t rewrite here', 'moab can’t limit here']);
  const calls: { url: string; body: string }[] = [];
  const f = (async (u: string, init: RequestInit) => (calls.push({ url: u, body: String(init.body) }), new Response(JSON.stringify({ needs_approval: true }), { status: 200 }))) as unknown as typeof fetch;
  const r = await applyCampaigns('run_1', split.changes, { env: { MOAB_GLOW_KEY: 'moab_wsk_x' }, fetch: f });
  expect(r.ok).toBe(false);
  expect(calls.map((c) => c.url)).toEqual(['https://moabcrm.com/api/glow/v1/campaigns/ag_1/steps']);
  expect(JSON.parse(calls[0]!.body)).toMatchObject({ idempotency_key: 'run_1:a1:0', reason: '2 of 400' });
  expect(r.lines[0]).toContain('waiting for your approval in Moab');
  // Nothing but campaign changes: nothing left to run.
  expect(splitCampaigns(block(rewrite)).rest).toBeNull();
  // No key file: nothing is sent.
  expect((await applyCampaigns('run_2', split.changes, { env: { error: 'no ~/.glow/outbound.env' }, fetch: f })).ok).toBe(false);
  expect(calls.length).toBe(1);
});
