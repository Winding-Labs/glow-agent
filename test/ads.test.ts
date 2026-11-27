// Ad schedules on the runner (lib/ads.mjs): money. A schedule core writes parses here; a day's figure sets only the
// product's live budgets (by name, both networks) and adds up to the cent; a $0 day pauses them and the next day starts
// those again. Glow's day (core dayPlan) splits it and can only lower it; it holds it in an outage; a budget someone else
// changed stays until the owner adopts or reverts it; an account that can't spend is left out; a permanent refusal waits
// a day. A fake Google and Meta answer every call; anything else throws.
import { expect, test } from 'bun:test';
import { adScheduleBrief } from '../../core/src/ad-schedule';
// @ts-expect-error plain JS
import { dayBudgets, dueSchedules, keepSchedule, scheduleOf, setToday } from '../lib/ads.mjs';

const ZEST = { id: 'n_zest', name: 'Zest' };
const products = [ZEST, { id: 'n_hl', name: 'Highlights.AI' }, { id: 'n_mechy', name: 'Mechy' }];
const sources = [
  { provider: 'google_ads', id: '1111111111@2222222222', label: 'Zest', node_id: 'n_zest', enabled: true },
  { provider: 'meta_ads', id: 'act_55555', label: 'Shared', node_id: 'n_hl', enabled: true, split: [{ prefix: 'Moab', node_id: 'n_moab' }] },
];

function fakeAds() {
  const writes: string[] = [];
  const paused = new Set<string>();
  const meta = { status: 1 };
  // What a write set stays set, as on the networks.
  const budget = new Map<string, string>([['customers/1/campaignBudgets/9', '10000000'], ['c1', '500']]);
  const f = async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const body = String(init.body ?? '');
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (u.host === 'oauth2.googleapis.com') return json({ access_token: 'g' });
    if (u.pathname.endsWith('/googleAds:search')) {
      expect((init.headers as Record<string, string>)['login-customer-id']).toBe('2222222222');
      const q = JSON.parse(body).query as string;
      if (q.includes('FROM billing_setup')) return json({ results: [{ billingSetup: { status: 'APPROVED' } }] });
      if (q.includes('customer.status')) return json({ results: [{ customer: { status: 'ENABLED' } }] });
      if (q.includes('metrics.impressions')) return json({ results: [{ metrics: { impressions: '120' } }] });
      return json({ results: [
        { campaign: { resourceName: 'customers/1/campaigns/1', name: 'Zest | Search', servingStatus: paused.has('customers/1/campaigns/1') ? 'NONE' : 'SERVING' }, campaignBudget: { resourceName: 'customers/1/campaignBudgets/9', amountMicros: budget.get('customers/1/campaignBudgets/9'), period: 'DAILY' } },
        { campaign: { resourceName: 'customers/1/campaigns/2', name: 'Zest | Old', servingStatus: 'ENDED' }, campaignBudget: { resourceName: 'customers/1/campaignBudgets/8', amountMicros: '50000000', period: 'DAILY' } },
      ].filter((r) => !paused.has(r.campaign.resourceName)) });
    }
    if (u.pathname.endsWith(':mutate')) {
      writes.push(`google ${u.pathname.split('/').pop()} ${body}`);
      for (const op of JSON.parse(body).operations) {
        if (op.update.status) (op.update.status === 'PAUSED' ? paused.add(op.update.resourceName) : paused.delete(op.update.resourceName));
        if (op.update.amountMicros) budget.set(op.update.resourceName, op.update.amountMicros);
      }
      return json({ results: [] });
    }
    if (u.host === 'graph.facebook.com' && u.pathname.endsWith('/act_55555') && !init.method) return json({ account_status: meta.status });
    if (u.host === 'graph.facebook.com' && u.pathname.endsWith('/act_55555/campaigns')) {
      const live = (id: string) => (paused.has(id) ? 'PAUSED' : 'ACTIVE');
      return json({ data: [
        { id: 'c1', name: 'Zest | Sales', effective_status: live('c1'), daily_budget: budget.get('c1'), adsets: { data: [{ id: 's1', effective_status: 'ACTIVE', start_time: '2026-11-01T00:00:00-0700' }] } },
        { id: 'c2', name: 'Mechy | Sales', effective_status: 'ACTIVE', daily_budget: '700' },
        { id: 'c3', name: 'test 2026-11-14 something', effective_status: 'ACTIVE', daily_budget: '900' },
      ].filter((c) => c.effective_status === 'ACTIVE') });
    }
    if (u.host === 'graph.facebook.com' && init.method === 'POST') {
      const id = u.pathname.split('/').pop()!;
      const p = new URLSearchParams(body);
      writes.push(`meta ${id} ${p.toString()}`);
      if (p.get('status')) (p.get('status') === 'PAUSED' ? paused.add(id) : paused.delete(id));
      if (p.get('daily_budget')) budget.set(id, p.get('daily_budget')!);
      return json({ success: true });
    }
    throw new Error(`unexpected ${init.method ?? 'GET'} ${url}`);
  };
  return { f, writes, meta, budget };
}

test('an Ad schedule sets the day on the product’s live budgets only, $0 pauses and the next day starts them', async () => {
  const brief = adScheduleBrief(ZEST, [42, 42, 42, 42, 42, 31, 0], { products, sources });
  expect(brief.title).toBe('Ad schedule · Zest · Mon–Fri $42, Sat $31, Sun $0');
  const spec = scheduleOf(brief.detail);
  expect(spec.accounts.map((a: { mine: string[] | null }) => a.mine)).toEqual([null, ['Zest']]);
  // A tampered or wrong block never sets anything.
  expect(scheduleOf(brief.detail.replace('[42,', '[420,')).error).toContain('seven whole dollars');
  expect(scheduleOf(brief.detail.replace('"act_55555"', '"55555"')).error).toContain('account id');

  const env = { GOOGLE_ADS_CLIENT_ID: 'a', GOOGLE_ADS_CLIENT_SECRET: 'b', GOOGLE_ADS_DEVELOPER_TOKEN: 'c', GOOGLE_ADS_OAUTH_REFRESH_TOKEN: 'd', META_ADS_TOKEN: 'm' };
  const { f, writes, meta } = fakeAds();
  const state = keepSchedule({ v: 1, products: {} }, spec, 'run1');
  // Monday $42 from $10 + $5 live (the ended campaign, Mechy's and the unnamed one aren't Zest's), Glow's plan unread:
  // scaled as they're split now, all of it the same day.
  const [mon] = await setToday(state, [ZEST.id], { env, fetch: f, now: Date.parse('2026-11-16T20:00:00Z') });
  expect(mon.ok).toBe(true);
  expect(writes).toEqual([
    'meta c1 daily_budget=1400',
    'google campaignBudgets:mutate {"operations":[{"update":{"resourceName":"customers/1/campaignBudgets/9","amountMicros":"28000000"},"updateMask":"amountMicros"}]}',
  ]);
  expect(mon.lines.join('\n')).toContain('Total $15.00 → $42.00 a day over 2 live campaigns and ad sets.');
  expect(state.products[ZEST.id].applied.date).toBe('2026-11-16');
  expect(state.products[ZEST.id].set).toEqual({ c1: 1400, 'customers/1/campaignBudgets/9': 2800 });

  // Sunday $0: both paused and remembered; Monday after, started again first, then set.
  writes.length = 0;
  await setToday(state, [ZEST.id], { env, fetch: f, now: Date.parse('2026-11-22T20:00:00Z') });
  expect(writes.map((w) => w.split(' {')[0])).toEqual(['google campaigns:mutate', 'meta c1 status=PAUSED']);
  expect(state.products[ZEST.id].paused).toHaveLength(2);
  writes.length = 0;
  const [next] = await setToday(state, [ZEST.id], { env, fetch: f, now: Date.parse('2026-11-23T20:00:00Z') });
  expect(writes[0]).toContain('"status":"ENABLED"');
  expect(writes[1]).toBe('meta c1 status=ACTIVE');
  expect(state.products[ZEST.id].paused).toEqual([]);
  expect(next.lines.join('\n')).toContain('Started again 2 paused before.');
  // A closed Meta account's campaigns, still ACTIVE to the API, take no share of the day.
  meta.status = 101;
  writes.length = 0;
  await setToday(state, [ZEST.id], { env, fetch: f, now: Date.parse('2026-11-24T20:00:00Z') });
  expect(writes.filter((w) => w.startsWith('meta'))).toEqual([]);

  // The split holds to the cent, and none goes under $1. Glow's plan is set as it is when it places less (a lane that
  // can't spend, Meta's limit), scaled down only past the figure; too little for $1 each sets nothing.
  const plan = dayBudgets([{ cents: 333 }, { cents: 333 }, { cents: 334 }, { cents: 50 }], 17);
  expect(plan.items.reduce((a: number, x: { to: number }) => a + x.to, 0)).toBe(1700);
  expect(Math.min(...plan.items.map((x: { to: number }) => x.to))).toBeGreaterThanOrEqual(100);
  const two = [{ id: 'a', cents: 500 }, { id: 'b', cents: 500 }];
  expect(dayBudgets(two, 30, { a: 2000, b: 600 }).items.map((x: { to: number }) => x.to)).toEqual([2000, 600]);
  expect(dayBudgets(two, 20, { a: 2000, b: 600 }).items.map((x: { to: number }) => x.to)).toEqual([1538, 462]);
  expect(dayBudgets(two, 1).error).toBe('too_little');
});

test('Glow’s day and the guards: its split, outside changes, adopt and revert, an outage hold, a closed account, refusals', async () => {
  const HW = { id: 'n_hw', name: 'HiWith' };
  const budget = new Map([['s_win', '1000'], ['s_scout', '500']]);
  let status = 1, refuse = false;
  const writes: string[] = [];
  const f = async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    if (u.pathname.endsWith('/act_77777') && !init.method) return json({ account_status: status, disable_reason: 0, spend_cap: '0', amount_spent: '10000' });
    if (u.pathname.endsWith('/act_77777/campaigns')) return json({ data: [
      { id: 'c_hw', name: 'HiWith | Sales', effective_status: 'ACTIVE', adsets: { data: [
        { id: 's_win', name: 'HiWith | test 2026-11-10 old name', effective_status: 'ACTIVE', daily_budget: budget.get('s_win') },
        { id: 's_scout', name: 'HiWith | scout broad', effective_status: 'ACTIVE', daily_budget: budget.get('s_scout') },
      ].filter((x) => !writes.includes(`meta ${x.id} status=PAUSED`) || writes.includes(`meta ${x.id} status=ACTIVE`)) } },
      { id: 'c_mechy', name: 'Mechy | Sales', effective_status: 'ACTIVE', daily_budget: '5000' },
    ] });
    if (init.method === 'POST') {
      const id = u.pathname.split('/').pop()!;
      const p = new URLSearchParams(String(init.body));
      if (refuse) return new Response(JSON.stringify({ error: { code: 100, message: 'Ad account status is ineligible to manage ads' } }), { status: 400 });
      writes.push(`meta ${id} ${p.toString()}`);
      if (p.get('daily_budget')) budget.set(id, p.get('daily_budget')!);
      return json({ success: true });
    }
    throw new Error(`unexpected ${init.method ?? 'GET'} ${url}`);
  };
  const spec = scheduleOf(adScheduleBrief(HW, [42, 42, 42, 42, 42, 42, 42], { products: [HW, { id: 'n_mechy', name: 'Mechy' }], sources: [{ provider: 'meta_ads', id: 'act_77777', label: 'Shared', node_id: 'n_hl', enabled: true }] }).detail);
  const state = keepSchedule({ v: 1, products: {} }, spec, 'run1');
  const env = { META_RUNNER_TOKEN: 'r' };
  const glow = (usd = 42, lanes: Record<string, number> = { s_win: 3000, s_scout: 1200 }) => ({ [HW.id]: { usd, lanes } });
  const facts = (more = {}) => ({ plan: glow(), holds: {}, decisions: {}, blocked: {}, ...more });
  const day = (d: number) => Date.parse(`2026-11-${d}T20:00:00Z`);

  // Glow's split of the $42, as it is.
  const [mon] = await setToday(state, [HW.id], { env, facts: facts(), fetch: f, now: day(16) });
  expect(writes).toEqual(['meta s_win daily_budget=3000', 'meta s_scout daily_budget=1200']);
  expect(mon.changes).toContainEqual(expect.objectContaining({ object_id: 's_win', field: 'daily_budget', before: '1000', after: '3000', actor: 'runner' }));

  // Someone sets the scout to $9: left as it is and posted once as an outside change; the owner reverts it, and the
  // next day the runner sets it back to Glow's split.
  budget.set('s_scout', '900');
  writes.length = 0;
  const [tue] = await setToday(state, [HW.id], { env, facts: facts(), fetch: f, now: day(17) });
  expect(tue.changes).toContainEqual(expect.objectContaining({ object_id: 's_scout', before: '1200', after: '900', actor: 'external' }));
  expect(writes).toEqual([]);
  const [wed] = await setToday(state, [HW.id], { env, facts: facts({ decisions: { s_scout: { action: 'revert', at: Math.floor(day(18) / 1000) } } }), fetch: f, now: day(18) });
  expect(wed.changes.find((c: { object_id: string }) => c.object_id === 's_scout')).toMatchObject({ before: '900', after: '1200', actor: 'runner' });

  // An outage hold: due again the same day, both lanes paused; cleared, both started again.
  const held = facts({ holds: { [HW.id]: { kind: 'outage', why: 'Its jobs fail.', since: '2026-11-18T21:00:00Z' } } });
  expect(dueSchedules(state, day(18) + 60_000, held)).toHaveLength(1);
  writes.length = 0;
  await setToday(state, [HW.id], { env, facts: held, fetch: f, now: day(18) + 60_000 });
  expect(writes.sort()).toEqual(['meta s_scout status=PAUSED', 'meta s_win status=PAUSED']);
  expect(dueSchedules(state, day(18) + 120_000, facts())).toHaveLength(1);
  await setToday(state, [HW.id], { env, facts: facts(), fetch: f, now: day(18) + 120_000 });
  expect(writes.filter((w) => w.endsWith('status=ACTIVE')).sort()).toEqual(['meta s_scout status=ACTIVE', 'meta s_win status=ACTIVE']);

  // The winner set to $25 by hand and adopted: it stays as they set it, the scout keeps Glow's split, and it isn't
  // posted again. Glow's day under the signed one wins ($30), never over it ($60).
  budget.set('s_win', '2500');
  const [thu] = await setToday(state, [HW.id], { env, facts: facts(), fetch: f, now: day(19) });
  expect(thu.changes).toContainEqual(expect.objectContaining({ object_id: 's_win', actor: 'external' }));
  writes.length = 0;
  await setToday(state, [HW.id], { env, facts: facts({ decisions: { s_win: { action: 'adopt', at: Math.floor(day(20) / 1000) } } }), fetch: f, now: day(20) });
  const [sat] = await setToday(state, [HW.id], { env, facts: facts({ plan: glow(30, { s_win: 2000, s_scout: 1000 }) }), fetch: f, now: day(21) });
  expect(writes).toEqual(['meta s_scout daily_budget=500']);
  expect(sat.changes.some((c: { actor: string }) => c.actor === 'external')).toBe(false);
  expect(sat.lines[0]).toContain('$30');
  const [sun] = await setToday(state, [HW.id], { env, facts: facts({ plan: glow(60) }), fetch: f, now: day(22) });
  expect(sun.lines[0]).toContain(': $42 (');

  // A closed account: left out, nothing written. A refusal that an hour won't change: tried again tomorrow, not within
  // the hour.
  status = 101;
  writes.length = 0;
  const [mon2] = await setToday(state, [HW.id], { env, facts: facts(), fetch: f, now: day(23) });
  expect(writes).toEqual([]);
  expect(mon2.lines.join('\n')).toContain('Left out');
  status = 1;
  refuse = true;
  const [tue2] = await setToday(state, [HW.id], { env, facts: facts({ plan: glow(42, { s_win: 3000, s_scout: 1500 }) }), fetch: f, now: day(24) });
  expect(tue2.code).toBe('ads_refused');
  expect(dueSchedules(state, day(24) + 3_700_000)).toHaveLength(0);
});
