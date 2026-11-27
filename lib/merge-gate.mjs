// The merge gate (0.1.37, 2026-11-18, the owner's takeaways: "make the hold binding"): Claude Code's PreToolUse hook on
// Bash in every session the runner starts (argsFor --settings), never in a session you start yourself. A run merges a
// pull request only once all its checks passed, so a product repo's money-ask hold check (.github/hold-check.sh in its
// CI: it fails a pull request that changes the paywall, price, checkout or offer within 7 days of the last such change,
// unless the owner labels it hold-override) holds Glow's runs instead of advising them; the repos' GitHub plan has no
// branch protection to do it. Refused, with why (exit 2: Claude Code hands the run the reason):
//  - `gh pr merge`, or a merge through the API (`gh api …/pulls/N/merge`, GraphQL mergePullRequest), while a check of
//    that pull request failed or is still running;
//  - a run putting hold-override on a pull request (the owner's call alone);
//  - `git push` straight to the default branch of a repo with a hold check (the check runs on pull requests only).
// Anything else goes at once; so does what it can't read (no gh, no such pull request): the merge then fails on its own.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** A command's words, split like a shell would (quotes kept together), up to the first ; & | or newline. */
const words = (s) => [...String(s).split(/[;&|\n]/)[0].matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
/** gh pr merge's flags that take a value (the next word is that value, never the pull request). */
const VALUED = new Set(['-t', '--subject', '-b', '--body', '-F', '--body-file', '--match-head-commit', '-A', '--author-email', '-R', '--repo']);

/** What in a Bash command the gate checks: a merge (its pull request and repo, as gh takes them), a hold-override label,
 *  a git push (its words after `push`), or null. Every match in the command, in its order. Pure. */
export function gatesOf(cmd) {
  const out = [];
  const c = String(cmd ?? '');
  if (/\bgh\s+(pr|issue)\s+(edit|create)\b[^;&|\n]*(--add-label|--label|-l)\b[^;&|\n]*hold-override|\bgh\s+api\b[^;&|\n]*\/labels\b[^;&|\n]*hold-override/.test(c)) out.push({ kind: 'label' });
  for (const m of c.matchAll(/\bgh\s+pr\s+merge\b([^;&|\n]*)/g)) {
    const w = words(m[1]);
    let pr = null, repo = null;
    for (let k = 0; k < w.length; k++) {
      if (w[k] === '-R' || w[k] === '--repo') repo = w[k + 1] ?? null;
      else if (w[k].startsWith('--repo=')) repo = w[k].slice(7);
      if (VALUED.has(w[k])) k++;
      else if (!w[k].startsWith('-') && pr === null) pr = w[k];
    }
    out.push({ kind: 'merge', pr, repo });
  }
  for (const m of c.matchAll(/\bgh\s+api\b[^;&|\n]*?(?:repos\/([\w.-]+\/[\w.-]+)\/)?pulls\/(\d+)\/merge\b/g)) out.push({ kind: 'merge', pr: m[2], repo: m[1] ?? null });
  if (/\bmergePullRequest\b/.test(c)) out.push({ kind: 'graphql' });
  for (const m of c.matchAll(/\bgit\s+push\b([^;&|\n]*)/g)) out.push({ kind: 'push', args: words(m[1]) });
  return out;
}

/** The branches a git push writes to (`HEAD` and no refspec: the branch it's on). Pure. */
export function pushTargets(args, current) {
  const specs = args.filter((a) => !a.startsWith('-')).slice(1);
  return (specs.length ? specs : [current]).map((s) => {
    const dst = s.includes(':') ? s.split(':').pop() : s;
    const b = dst.replace(/^\+/, '').replace(/^refs\/heads\//, '');
    return b === 'HEAD' ? current : b;
  });
}

/** Why a pull request's checks keep it from merging (gh pr checks' buckets), or null. Pure. */
export function checksWhy(checks, pr) {
  const failed = checks.filter((x) => x.bucket === 'fail' || x.bucket === 'cancel').map((x) => x.name);
  if (failed.length) return `Pull request ${pr} can't merge: its checks failed (${failed.join(', ')}). When that's the money-ask hold (the repo's hold check: this change moves the paywall, price, checkout or offer while the last such change is still being read), the change waits for the hold to end; only the owner's hold-override label lets a fix of what's broken through, and a run never adds it. Otherwise fix what failed, push, and merge once it passes. Say in your report what waits and why.`;
  const pending = checks.filter((x) => x.bucket === 'pending').map((x) => x.name);
  if (pending.length) return `Pull request ${pr}'s checks are still running (${pending.join(', ')}): wait for them (gh pr checks ${pr} --watch), then merge.`;
  return null;
}

const run = (cmd, args, cwd) => {
  try {
    return execFileSync(cmd, args, { cwd, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (e) {
    return typeof e?.stdout === 'string' ? e.stdout.trim() : null;
  }
};

/** Why the command may not run, or null. */
function why(cmd, cwd) {
  for (const g of gatesOf(cmd)) {
    if (g.kind === 'label') return 'Only the owner puts hold-override on a pull request: leave it open, and say in your report what waits for the hold.';
    if (g.kind === 'graphql') return 'Merge with gh pr merge (it checks the pull request first), not through GraphQL.';
    if (g.kind === 'merge') {
      const sel = [...(g.pr ? [g.pr] : []), ...(g.repo ? ['-R', g.repo] : [])];
      const pr = g.pr ?? JSON.parse(run('gh', ['pr', 'view', ...sel, '--json', 'number'], cwd) || '{}').number;
      if (!pr) continue;
      let checks;
      try {
        checks = JSON.parse(run('gh', ['pr', 'checks', String(pr), ...(g.repo ? ['-R', g.repo] : []), '--json', 'name,bucket'], cwd) || '[]');
      } catch {
        continue;
      }
      const no = Array.isArray(checks) ? checksWhy(checks, `#${String(pr).replace(/^.*\//, '')}`) : null;
      if (no) return no;
    }
    if (g.kind === 'push') {
      const top = run('git', ['rev-parse', '--show-toplevel'], cwd);
      if (!top || !fs.existsSync(path.join(top, '.github', 'hold-check.sh'))) continue;
      const main = (run('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], cwd) || 'origin/main').replace(/^origin\//, '');
      const current = run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], cwd) || '';
      if (pushTargets(g.args, current).includes(main)) return `Don't push to ${main}: push your branch, open a pull request and merge it once its checks pass (the repo's money-ask hold check runs on pull requests).`;
    }
  }
  return null;
}

async function main() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let input = {};
  try {
    input = JSON.parse(raw);
  } catch {
    return 0;
  }
  const cmd = input?.tool_input?.command;
  if (typeof cmd !== 'string' || !/\b(gh|git)\b|hold-override/.test(cmd)) return 0;
  const cwd = typeof input.cwd === 'string' && path.isAbsolute(input.cwd) ? input.cwd : process.cwd();
  const no = why(cmd, cwd);
  if (!no) return 0;
  process.stderr.write(`Glow's merge gate: ${no}\n`);
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().then((code) => process.exit(code), () => process.exit(0));
}
