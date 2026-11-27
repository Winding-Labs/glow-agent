// A PostHog session replay as a person reads it: the timeline (second by second: pages, taps and clicks with the
// element's own words, what was typed where the recording kept it (never a password, email, phone, card or code field),
// scrolls, pauses, console errors, failed requests; pages and requests by path only, token-like parts as [id]; emails
// and long numbers masked) and an app recording's frames. Pure
// and plain JS, so the CLI ships alone (glow_replay, replay.mjs) and Glow's server reads the same words (packages/
// integrations posthog-replay.ts: the session review's replays, the previews' frames). Events are rrweb's, their gzip
// fields already inflated.

export const FRAME = /^data:image\/(webp|jpeg|png);base64,([A-Za-z0-9+/=]+)$/;
/** An app frame's image, its base64 without the line breaks Android's recorder puts in it (2026-11-14: every Android
 *  frame of Highlights' app had them, so its replays read as web with no frames). */
const frameOf = (w) => {
  const b64 = typeof w?.base64 === 'string' ? w.base64.replace(/\s+/g, '') : '';
  return FRAME.test(b64) ? b64 : null;
};

/** An app recording's screens, oldest first: the full frame, then each new one, which comes as an update of it. */
export function appFrames(events) {
  const out = [];
  for (const e of events) {
    const d = e.data ?? {};
    const wires = e.type === 2 && Array.isArray(d.wireframes) ? d.wireframes : e.type === 3 && d.source === 0 && Array.isArray(d.updates) ? d.updates.map((u) => u?.wireframe) : [];
    for (const w of wires) {
      const b64 = frameOf(w);
      if (!b64) continue;
      out.push({ t: e.timestamp, b64, mime: `image/${FRAME.exec(b64)[1]}`, width: Number(w.width) || 390, height: Number(w.height) || 844 });
      break;
    }
  }
  return out;
}
/** Console lines that say nothing about the product: a stack trace's frames (its first line says it), Android's
 *  animation timeouts and Chromium's GL chatter. */
// Not the product's: a stack line, Android's renderer, and Facebook's in-app browser closing its bridge as the visitor
// leaves ("Java object is gone": 2026-11-20, Gluten's and Stories's packs read it as the page's bug).
const NOISE = /(^|:\s)at\s+\S+\(.*\)\s*$|^FrameTracker:|GL ERROR|gles2_cmd_decoder|Java object is gone/;
/** PostHog's own custom events worth a line. */
const CUSTOM = { 'window hidden': 'left the page (tab or app hidden)', 'window visible': 'back on the page', sessionIdle: 'went idle' };

/** A path part that reads like a token or an id (a reset or magic-link code, a uuid, a hash), not a word or a slug. */
const tokenish = (s) => s.length >= 16 && /^[\w.~%=-]+$/.test(s) && /\d/.test(s) && /[a-z]/i.test(s) && !/^[a-z]+(-[a-z0-9]+)*$/i.test(s);
const masked = (s, n = 60) => String(s ?? '').replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]').replace(/\d[\d ]{5,}\d/g, '[number]').replace(/\s+/g, ' ').trim().slice(0, n);
const clock = (ms) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
/** Query keys that say what happened on a page (a sign-in sent back with ?error=state_mismatch, ?next=/device), the
 *  only ones a line keeps: every other key (a token, a code, an ad click id, an email) is left out. Zest, Nov 16–22: its
 *  Google sign-in failures read as plain "page /app/sign-in" (the ground truth's reader gaps). */
const SAID = /^(error|error_code|error_description|reason|status|step|next|redirect|redirect_to|return_to)$/i;
const pathOf = (p) => masked(p.split(/[?#]/, 1)[0].split('/').map((x) => (tokenish(x) ? '[id]' : x)).join('/'), 80);
/** A page or request as its path, token-like parts out, with only the query keys that say what happened (SAID). */
const where = (href) => {
  let p = String(href ?? '');
  let query = '';
  try {
    const u = new URL(p, 'https://x.invalid');
    if (/^https?:$/.test(u.protocol)) {
      query = [...u.searchParams].filter(([k]) => SAID.test(k)).slice(0, 3)
        .map(([k, v]) => `${k}=${/^(next|redirect|redirect_to|return_to)$/i.test(k) ? pathOf(v) : tokenish(v) ? '[id]' : masked(v, 40)}`).join('&');
      if (/^https?:\/\//.test(p)) p = u.pathname;
    }
  } catch {
    // an app's screen
  }
  return `${pathOf(p)}${query ? `?${query}` : ''}`;
};
const INTERACTIVE = new Set(['a', 'button', 'input', 'select', 'textarea', 'label', 'summary', 'option']);
const ROLES = /^(button|link|tab|menuitem|checkbox|radio|switch|option)$/;

/** The page's nodes by id (rrweb's full snapshot, then its changes), to name what was tapped. */
function nodeIndex() {
  const byId = new Map();
  const add = (n, parent) => {
    if (!n || typeof n.id !== 'number') return;
    byId.set(n.id, { tag: String(n.tagName ?? '').toLowerCase(), attrs: n.attributes ?? {}, text: n.type === 3 && !n.isStyle ? String(n.textContent ?? '') : '', parent, kids: [] });
    byId.get(parent)?.kids.push(n.id);
    for (const c of n.childNodes ?? []) add(c, n.id);
  };
  const textOf = (id, out = [], depth = 0) => {
    const n = byId.get(id);
    if (!n || depth > 12 || out.join(' ').length > 80 || ['script', 'style', 'svg'].includes(n.tag)) return out;
    if (n.text.trim()) out.push(n.text.trim());
    for (const k of n.kids) textOf(k, out, depth + 1);
    return out;
  };
  const label = (id) => {
    let n = byId.get(id), at = id;
    for (let up = 0; n && up < 5 && !(INTERACTIVE.has(n.tag) || ROLES.test(String(n.attrs.role ?? ''))); up++) (at = n.parent), (n = byId.get(at));
    if (!n) (n = byId.get(id)), (at = id);
    if (!n) return 'something';
    const a = n.attrs;
    const own = masked(a['aria-label'] || a.title || a.alt || '', 50);
    // A box's placeholder is a hint, not what's in it (2026-11-22: Highlights' "3 days in New York with kids" read as
    // the trip someone planned).
    if (!own && a.placeholder && ['input', 'textarea'].includes(n.tag)) return `${n.tag} with the hint “${masked(a.placeholder, 50)}”`;
    const words = own || masked(textOf(at).join(' ') || a.name || a.type || '', 50);
    return `${n.tag || 'element'}${words ? ` “${words}”` : ''}`;
  };
  return { byId, add, label };
}

/** Fields whose value a line never shows. */
const SECRET = /pass|email|e-mail|phone|tel|card|cc-|cvc|cvv|ssn|otp|one-time|code|token|pin|iban|account/i;
/** Meta pixel's own form fields (custom data, user data, experiments). */
const PIXEL_FIELD = /^(cd|ud|udff|expv2|cs_est|rqm)\[/;
/** Input events on 3 or more fields within 100 ms: the page (or the browser's autofill) filling them, not typing. */
function burstFilled(ev) {
  const inputs = ev.filter((e) => e.type === 3 && e.data?.source === 5);
  const out = new Set();
  for (let i = 0, j = 0; i < inputs.length; i++) {
    while (inputs[i].timestamp - inputs[j].timestamp > 100) j++;
    const near = inputs.slice(j, i + 1);
    if (new Set(near.map((x) => x.data.id)).size >= 3) for (const x of near) out.add(x);
  }
  return out;
}

/** How soon after a click the same page loading again is a reload, and how long after a load a scroll is the browser
 *  putting the page back where it was (2026-11-22: Zest's restored scroll positions read as people scrolling). */
const RELOAD_MS = 10_000;
const RESTORE_MS = 1_500;

/** The recording as lines a person reads ("0:12 click button “Start free” on /"), its frames and what it was.
 *  `resume`: when reading picks up after a part left unread (epoch ms): no page is known from there until one loads
 *  (2026-11-22: ClassMetric's clicks after a 35-minute gap read as on the onboarding page it started on). */
export function timelineOf(events, { frames: most = 12, resume = 0 } = {}) {
  const ev = events.slice().sort((a, b) => a.timestamp - b.timestamp);
  const shots = appFrames(ev);
  const filled = burstFilled(ev);
  const start = ev[0]?.timestamp ?? 0, end = ev.at(-1)?.timestamp ?? 0;
  // Each browser tab is its own page with its own element ids; with more than one, a line says which tab (2026-11-22:
  // Zest's second tab's click read as on the first tab's sign-in page).
  const wins = [...new Set(ev.map((e) => e.window ?? ''))];
  const tabs = new Map(wins.map((w) => [w, { dom: nodeIndex(), page: '', pageAt: 0, loaded: false, clicked: 0 }]));
  const lines = [], moments = [];
  let tab = tabs.get(wins[0] ?? ''), dom = tab?.dom ?? nodeIndex(), page = '', last = start, typing = null, scrolling = null, touch = null, loaded = false, clicked = 0, pageAt = 0;
  const failed = new Map(); // a failed request's path → its line and time, until the same path answers again
  const tag = () => (wins.length > 1 ? `tab ${wins.indexOf(tab.win) + 1}: ` : '');
  /** Line i again, its time and tab kept. */
  const redo = (i, s) => (lines[i] = `${lines[i].split(' ', 1)[0]} ${tag()}${s}`);
  const say = (t, s, moment = false) => {
    if (t - last > 15_000) lines.push(`${clock(last - start)} (nothing for ${Math.round((t - last) / 1000)}s)`);
    lines.push(`${clock(t - start)} ${tag()}${s}`);
    last = Math.max(last, t);
    typing = scrolling = null;
    if (moment) moments.push(t);
  };
  for (const [w, x] of tabs) x.win = w;
  let gapped = !resume;
  for (const e of ev) {
    const d = e.data ?? {};
    if (!gapped && e.timestamp >= resume) {
      gapped = true;
      for (const x of tabs.values()) x.page = '';
      page = '';
    }
    // This event's tab: its page, elements and clicks.
    const next = tabs.get(e.window ?? '');
    if (next && next !== tab) {
      Object.assign(tab, { page, pageAt, loaded, clicked });
      tab = next;
      ({ dom, page, pageAt, loaded, clicked } = tab);
      typing = scrolling = null;
    }
    if (e.type === 2 && d.node) dom.add(d.node, undefined);
    // A page: a load (rrweb's meta), a pageview, or an app's own route change (posthog-js $url_changed: Expo web's
    // /app/join → /app/waiting read as one page before). The same page loaded again within RELOAD_MS of a click is a
    // reload: a sign-in that sends people back where they started shows only so (Zest's /device, Nov 17: "Continue with
    // Google", then the same sign-in page), when the page was on screen before that click: posthog-js writes a second
    // meta for a page a click just opened (Moab, Nov 2026), and the recorder's own new snapshots (after idle, a hidden
    // tab) are no click's.
    const href = e.type === 4 ? d.href : e.type === 5 && (d.tag === '$pageview' || d.tag === '$url_changed') ? d.payload?.href : null;
    if (href && where(href) !== page) {
      page = where(href);
      pageAt = e.timestamp;
      say(e.timestamp, `page ${page}${e.type === 4 && d.width ? ` (${d.width}×${d.height})` : ''}`, true);
    } else if (href && e.type === 4 && /^https?:/.test(href) && loaded && clicked && pageAt < clicked && e.timestamp - pageAt > 2000 && e.timestamp - clicked < RELOAD_MS) {
      say(e.timestamp, `reloaded ${page}`, true);
      clicked = 0;
      pageAt = e.timestamp;
    } else if (e.type === 3 && d.source === 0) {
      for (const a of Array.isArray(d.adds) ? d.adds : []) dom.add(a?.node, a?.parentId);
      for (const x of Array.isArray(d.texts) ? d.texts : []) if (dom.byId.get(x?.id)) dom.byId.get(x.id).text = String(x.value ?? '');
      for (const x of Array.isArray(d.attributes) ? d.attributes : []) if (dom.byId.get(x?.id) && x.attributes) Object.assign(dom.byId.get(x.id).attrs, x.attributes);
    } else if (e.type === 3 && d.source === 2 && d.type === 7) {
      touch = d;
    } else if (e.type === 3 && d.source === 2 && ([2, 4].includes(d.type) || (d.type === 9 && !dom.byId.has(d.id)))) {
      // A web page's tap is its click (named by the element); an app's is where the finger went down and came up.
      const xy = (p) => `${Math.round(p.x ?? 0)},${Math.round(p.y ?? 0)}`;
      const swipe = d.type === 9 && touch && Math.hypot((d.x ?? 0) - (touch.x ?? 0), (d.y ?? 0) - (touch.y ?? 0)) > 30;
      const what = d.type === 9 ? (swipe ? `swipe from ${xy(touch)} to ${xy(d)}` : `tap at ${xy(d)}`) : `${d.type === 4 ? 'double click' : 'click'} ${dom.byId.has(d.id) ? dom.label(d.id) : `at ${xy(d)}`}`;
      say(e.timestamp, `${what}${page ? ` on ${page}` : ''}`, true);
      touch = null;
      clicked = e.timestamp;
    } else if (e.type === 3 && d.source === 5) {
      // The page setting a value (an audio player's seek bar as it plays: rrweb's userTriggered false) is nobody's
      // input, and a slider is moved, not typed in (2026-11-20: Stories's pack read 84 "typed in input “Seek”" lines
      // over stop 1's playback as a visitor searching).
      // What they typed shows, the field's last value, where the recording kept it (not masked) and the field isn't a
      // secret's; an empty value is nobody typing (2026-11-22: Highlights' empty "Your email" events read as typing).
      // A hidden field, Meta's pixel fields and fields filled at once (a person types in one at a time) are the page's
      // (2026-11-23: HiWith's read as "typed “pack” in input “offer”" and 12 "expv2[…]" lines in one moment), and a
      // file field holds the browser's fake path: they chose a file.
      const n = dom.byId.get(d.id);
      if (n?.attrs.type === 'hidden' || PIXEL_FIELD.test(n?.attrs.name ?? '') || filled.has(e)) continue;
      const slider = n && (n.attrs.type === 'range' || n.attrs.role === 'slider');
      if (n?.attrs.type === 'file') {
        if (d.userTriggered !== false && d.text) say(e.timestamp, `chose a file in ${dom.label(d.id)}`);
        continue;
      }
      const value = typeof d.text === 'string' ? d.text.trim() : '';
      // A code can sit in a field with no telling name: a number field, a short one, one box a digit, 4–8 digits alone.
      const secret = !n || SECRET.test([n.attrs.type, n.attrs.name, n.attrs.id, n.attrs.autocomplete, n.attrs['aria-label'], n.attrs.placeholder].filter(Boolean).join(' '))
        || /numeric|decimal/.test(n.attrs.inputmode ?? '') || Number(n.attrs.maxlength) > 0 && Number(n.attrs.maxlength) <= 8 || /^\d{1,8}$/.test(value);
      const shown = !value ? '' : /^\*+$/.test(value) || secret ? ' (what they typed isn\'t shown)' : ` “${masked(value, 60)}”`;
      if (d.userTriggered !== false && (value || slider || typeof d.text !== 'string')) {
        const line = slider ? `moved the slider ${dom.label(d.id).replace(/^\S+ /, '')}` : `typed${shown || ' (what they typed isn\'t shown)'} in ${dom.label(d.id)}`;
        if (typing === d.id && lines.length) redo(lines.length - 1, line);
        else {
          say(e.timestamp, line);
          typing = d.id;
        }
      }
    } else if (e.type === 3 && d.source === 3 && e.timestamp - pageAt > RESTORE_MS) {
      const to = `scrolled to ${Math.round(d.y ?? 0)}px`;
      if (scrolling !== null) redo(scrolling, to);
      else {
        say(e.timestamp, to);
        scrolling = lines.length - 1;
      }
    } else if (e.type === 5 && CUSTOM[d.tag]) {
      say(e.timestamp, CUSTOM[d.tag]);
    } else if (e.type === 6 && d.plugin === 'rrweb/console@1' && d.payload?.level === 'error') {
      // A web replay logs an array of strings; an app replay can log one string, and a stack trace a line at a time.
      const said = d.payload.payload, text = (Array.isArray(said) ? said : said == null ? [] : [String(said)]).join(' ');
      const line = `console error: ${masked(text, 160)}`;
      if (!NOISE.test(text) && !lines.slice(-8).some((x) => x.endsWith(line))) say(e.timestamp, line);
    } else if (e.type === 6 && d.plugin === 'rrweb/network@1') {
      // A failed request says when the same path worked again: a poll that failed once and went on (Zest's one 503 on
      // /api/v1/sessions, Nov 21) isn't what stopped anyone, and with failures alone it read as the page dying there.
      for (const r of d.payload?.requests ?? []) {
        const status = Number(r?.responseStatus), at = pathOf(String(r?.name ?? '').replace(/^https?:\/\/[^/]+/, ''));
        if (status >= 400) {
          say(e.timestamp, `request failed: ${status} ${r.method ? `${r.method} ` : ''}${where(r.name)}`);
          if (!failed.has(at)) failed.set(at, { line: lines.length - 1, t: e.timestamp });
        } else if (status > 0 && failed.has(at)) {
          const f = failed.get(at);
          lines[f.line] += ` (worked again ${Math.max(1, Math.round((e.timestamp - f.t) / 1000))}s later)`;
          failed.delete(at);
        }
      }
    }
    if (e.type === 4) loaded = true;
    if (e.type === 3 && d.source !== 0) last = Math.max(last, e.timestamp); // someone was there (a move, a scroll)
  }
  if (ev.length) lines.push(`${clock(end - start)} end`);
  // An app's frames: the one showing at each tap and screen, then the first and last, at most `most`.
  const at = (t) => shots.filter((s) => s.t <= t + 500).at(-1) ?? shots[0];
  const frames = [...new Set([shots[0], ...moments.map(at), shots.at(-1)].filter(Boolean))];
  const keep = frames.length > most ? frames.filter((_, k) => k % Math.ceil(frames.length / most) === 0) : frames;
  return { kind: shots.length ? 'app' : 'web', start: start ? new Date(start).toISOString() : null, duration_s: Math.round((end - start) / 1000), lines, frames: keep.map((s) => ({ ...s, at: clock(s.t - start) })) };
}
