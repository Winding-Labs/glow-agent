// The Glow hook, run by the coding agent when it finishes a reply, and by Claude Code when a session starts (installed to
// ~/.glow by `npx @winding-labs/glow`).
//
//   claude-stop  Claude Code's Stop hook, run in the background (asyncRewake). Reports the reply, then listens for a
//                message from Glow for up to 25 minutes while the session is idle. A message wakes Claude: it is printed
//                to stderr and the hook exits 2. A newer reply in the same session takes over the listening.
//   codex-stop   Codex's Stop hook (runs before the turn ends; ~1 s). Reports the reply; a waiting message comes back as
//                {"decision":"block","reason":…}, which Codex takes as the next prompt.
//   claude-start Claude Code's SessionStart hook (0.1.35, 2026-11-17). The holds Glow keeps on the product this repo is
//                linked to (the money-ask freeze or hold, the Google update hold, the ads hold: GET /api/v1/agent/holds,
//                one request) go into the new session's context, so a session the owner starts by hand keeps them as
//                Glow's own runs do (in glow_memory). The server sends only its own words, dates and the product's name,
//                and every hold only holds work back; the lines are masked, stripped of control characters and capped
//                here all the same. A repo no product links gets the ad set hold alone (ash, where ad work runs). Nothing
//                for an ignored repo, a session Glow started, or any failure.
//
// `npx @winding-labs/glow messages off` stops both: Glow then holds no message for this computer's sessions.
// A repo ignored here (`glow ignore`, /glow:ignore) sends nothing at all: the hook stops before any request. A session
// Glow started here (`glow run`, lib/runner.mjs) is the runner's to report.
//
// A message reaches the agent only if this computer's Glow phone signed it (core checkSigned: after Face ID, over its id,
// this computer, this session and its exact text, within a day, once); any other is dropped here, whatever Glow says.
//
// Quiet by design: whatever goes wrong, it exits 0 and the agent carries on. Nothing is written to a log.
import fs from 'node:fs';
import path from 'node:path';
import {
  api, checkSigned, dir, gitContext, ignored, mask, messagePayload, pinPhone, printable, prIn, promptIn, readConfig, repoOf, runMarker, SESSION_RE, sha, SIGNED_MESSAGE_TTL_S, tools,
  writeConfig,
} from './core.mjs';

const LISTEN_MS = 25 * 60_000;
// GLOW_POLL_MS only speeds up the tests (timing, never where anything is sent).
const POLL_MS = Math.max(50, Number(process.env.GLOW_POLL_MS) || 15_000);
const REPOS_FRESH_MS = 2 * 60_000;
const MESSAGE_MAX = 20_000;

const mode = process.argv[2];
const agent = mode === 'codex-stop' ? 'codex' : mode === 'claude-stop' || mode === 'claude-start' ? 'claude_code' : null;
const HOLD_LINES = 8, HOLD_LINE_MAX = 600;

main().then(
  (code) => process.exit(code ?? 0),
  () => process.exit(0),
);

async function main() {
  if (!agent) return 0;
  const input = await stdinJson();
  const cfg = readConfig();
  if (!cfg || cfg.off) return 0;
  if (mode === 'claude-start') return start(input, cfg);
  const session = typeof input.session_id === 'string' ? input.session_id : '';
  if (!SESSION_RE.test(session)) return 0;
  // A session Glow started here (`glow run`): the runner sends its reply itself.
  if (fs.existsSync(runMarker(session))) return 0;
  const cwd = typeof input.cwd === 'string' && path.isAbsolute(input.cwd) ? input.cwd : process.cwd();
  const repo = repoOf(cwd);
  if (!repo || ignored(repo, cfg) || !(await linked(cfg, repo))) return 0;

  const reply = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : '';
  const inbox = cfg.messages !== false;
  let messages = [];
  if (reply.trim()) {
    const ctx = gitContext(cwd);
    const pr = prIn(reply, repo);
    // The request this reply answers (masked), so Glow can name the recipe you ran; `recipes off` leaves it out.
    const prompt = cfg.recipes === false ? '' : promptIn(input.transcript_path);
    const res = await api(cfg, 'POST', '/api/v1/agent/reports', {
      agent, session_id: session, repo, ...(ctx.branch ? { branch: ctx.branch } : {}), message: mask(reply).slice(0, MESSAGE_MAX), ...(prompt ? { prompt } : {}), commits: ctx.commits, ...(pr ? { pr_url: pr } : {}), inbox, tools: tools(),
    }, agent === 'codex' ? 6_000 : 10_000);
    if (res.status === 401 || res.status === 403) return 0;
    if (res.json?.skipped === 'repo_not_linked' && Array.isArray(res.json.repos)) saveRepos(cfg, res.json.repos);
    messages = inbox && Array.isArray(res.json?.messages) ? res.json.messages : [];
  }
  const signed = messages.length ? await signedOnly(cfg, session, messages) : [];
  if (signed.length) return deliver(signed);
  if (agent === 'claude_code' && inbox) return listen(cfg, session, repo);
  return 0;
}

/** Claude Code, a session starting: the product's holds as its context (hookSpecificOutput.additionalContext on stdout).
 *  One request for any repo, linked or not, 4 s at most. */
async function start(input, cfg) {
  const session = typeof input.session_id === 'string' ? input.session_id : '';
  // A session Glow started here (`glow run`): its glow_memory carries the holds.
  if (session && (!SESSION_RE.test(session) || fs.existsSync(runMarker(session)))) return 0;
  const cwd = typeof input.cwd === 'string' && path.isAbsolute(input.cwd) ? input.cwd : process.cwd();
  const repo = repoOf(cwd);
  if (!repo || ignored(repo, cfg)) return 0;
  // Asked for any repo, linked or not (2026-11-17): the owner's ad work runs in repos no product links (ash), and the
  // ad set hold is the workspace's, so the server answers those with it alone.
  const res = await api(cfg, 'GET', `/api/v1/agent/holds?repo=${encodeURIComponent(repo)}`, undefined, 4_000);
  if (res.status !== 200 || !Array.isArray(res.json?.lines)) return 0;
  const lines = res.json.lines.filter((l) => typeof l === 'string').slice(0, HOLD_LINES).map((l) => printable(mask(l), HOLD_LINE_MAX).trim()).filter(Boolean);
  if (!lines.length) return 0;
  const product = printable(mask(String(res.json.product ?? '')), 80).trim() || 'the owner’s products';
  const text = `Holds Glow keeps on ${product} now (the owner's rules for every session in this repo, as Glow's own runs keep them; each only holds work back):\n${lines.map((l) => `- ${l}`).join('\n')}`;
  process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } })}\n`);
  return 0;
}

/** The messages this computer's Glow phone signed (each checked over what the agent would read); a phone not pinned yet
 *  is looked up once (core pinPhone). */
async function signedOnly(cfg, session, messages) {
  let c = cfg;
  if (!c.phone?.fingerprint) {
    const res = await api(c, 'GET', '/api/v1/agent/config', undefined, 5_000);
    if (res.status === 200) c = pinPhone(c, res.json?.phone);
  }
  const key = `${c.computer?.id ?? ''}:${agent}:${session}`;
  return messages.filter((m) => m && typeof m.id === 'string' && typeof m.body === 'string'
    && !checkSigned(c, m.signed, (at) => messagePayload({ message: m.id, computer: c.computer?.id ?? '', session_key: key, body_sha256: sha(m.body), issued_at: at }), SIGNED_MESSAGE_TTL_S));
}

/** Is this repo linked to a product? The list is cached in the config for up to 2 minutes, hits and misses alike, so a
 *  repo unlinked in Glow stops reporting within that. */
async function linked(cfg, repo) {
  if (Date.now() - Number(cfg.repos_at ?? 0) < REPOS_FRESH_MS) return Array.isArray(cfg.repos) && cfg.repos.includes(repo);
  const res = await api(cfg, 'GET', '/api/v1/agent/config', undefined, 5_000);
  if (res.status !== 200 || !Array.isArray(res.json?.repos)) return false;
  saveRepos(cfg, res.json.repos);
  return res.json.repos.includes(repo);
}

function saveRepos(cfg, repos) {
  try {
    const fresh = readConfig() ?? cfg;
    writeConfig({ ...fresh, repos: repos.filter((r) => typeof r === 'string').slice(0, 200), repos_at: Date.now() });
  } catch {
    // a read-only home: the next run asks again
  }
}

/** The messages for the agent, each under fixed words and the time its phone signed it: nothing Glow's server says
 *  beside the signed body (who sent it, when) reaches the agent. Claude: stderr + exit 2. Codex: a block decision. */
function deliver(messages) {
  const text = messages
    .filter((m) => m && typeof m.body === 'string')
    .map((m) => `Message from Glow, signed on this computer's Glow phone at ${timeOf(m.signed.at * 1000)}:\n\n${m.body}`)
    .join('\n\n---\n\n');
  if (!text) return 0;
  if (agent === 'codex') {
    process.stdout.write(`${JSON.stringify({ decision: 'block', reason: text })}\n`);
    return 0;
  }
  process.stderr.write(`${text}\n`);
  return 2;
}

const timeOf = (ms) => {
  const d = new Date(ms);
  return Number.isNaN(+d) ? 'just now' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

/**
 * Claude Code, idle: ask Glow for a message every 15 s for up to 25 minutes. One listener per session: a newer reply
 * writes its own token to the lock and this one stops. Stops too when Claude Code itself has gone, or when sending,
 * messages or this repo are turned off here.
 */
async function listen(cfg, session, repo) {
  const locks = path.join(dir(), 'sessions');
  fs.mkdirSync(locks, { recursive: true, mode: 0o700 });
  const lock = path.join(locks, `${sha(`${agent}:${session}`).slice(0, 24)}.lock`);
  const token = `${process.pid}:${Date.now()}`;
  fs.writeFileSync(lock, token, { mode: 0o600 });
  tidy(locks);
  const parent = process.ppid;
  const until = Date.now() + LISTEN_MS;
  const q = `/api/v1/agent/inbox?agent=${agent}&session=${encodeURIComponent(session)}`;
  try {
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (!mine(lock, token) || !alive(parent)) return 0;
      const now = readConfig();
      if (!now || now.off || now.messages === false || ignored(repo, now)) return 0;
      const res = await api(now, 'GET', q, undefined, 10_000);
      if (res.status === 401 || res.status === 403 || res.status === 404) return 0;
      const messages = Array.isArray(res.json?.messages) ? await signedOnly(now, session, res.json.messages) : [];
      if (messages.length) return deliver(messages);
    }
    return 0;
  } finally {
    if (mine(lock, token)) fs.rmSync(lock, { force: true });
  }
}

const mine = (lock, token) => {
  try {
    return fs.readFileSync(lock, 'utf8') === token;
  } catch {
    return false;
  }
};
const alive = (pid) => {
  if (process.ppid !== pid || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
};
/** Locks older than a day go. */
function tidy(locks) {
  try {
    for (const f of fs.readdirSync(locks)) {
      const p = path.join(locks, f);
      if (Date.now() - fs.statSync(p).mtimeMs > 86_400_000) fs.rmSync(p, { force: true });
    }
  } catch {
    // best effort
  }
}

/** The hook's input (≤ 4 MB of JSON on stdin), or {}. */
async function stdinJson() {
  const chunks = [];
  let n = 0;
  for await (const c of process.stdin) {
    n += c.length;
    if (n > 4 * 1024 * 1024) return {};
    chunks.push(c);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}
