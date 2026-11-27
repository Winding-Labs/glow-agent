// Which coding agents are on this computer, and adding or removing the Glow hook in each one's own settings:
//   Claude Code  ~/.claude/settings.json  hooks.Stop: the hook in the background (asyncRewake), so it can wake an idle
//                session when a message arrives; hooks.SessionStart (0.1.35): the product's holds into a new session's
//                context (hook.mjs claude-start, ≤ 10 s)
//   Codex        ~/.codex/hooks.json      hooks.Stop: the hook before the turn ends (≤ 15 s; it takes about a second)
// Every other key in those files is kept as it was. A file that isn't valid JSON is never overwritten.
//
// And Glow's plugin in each (/glow:status, /glow:ignore, /glow:unignore), from the marketplace in ~/.glow/marketplace,
// added and removed with the agent's own CLI (`claude plugin …`, `codex plugin …`) so it writes its settings its way.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dir, writeFileAtomic } from './core.mjs';

export const AGENTS = {
  claude_code: { label: 'Claude Code', bin: 'claude', home: '.claude', file: ['.claude', 'settings.json'], mode: 'claude-stop', start: 'claude-start' },
  codex: { label: 'Codex', bin: 'codex', home: '.codex', file: ['.codex', 'hooks.json'], mode: 'codex-stop' },
};

export const settingsFile = (id) => path.join(os.homedir(), ...AGENTS[id].file);
export const shimPath = () => path.join(dir(), 'hook');

/** On PATH, or its settings folder exists. */
export function detect() {
  const dirs = String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const onPath = (bin) => dirs.some((d) => {
    try {
      fs.accessSync(path.join(d, bin), fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  return Object.keys(AGENTS).filter((id) => onPath(AGENTS[id].bin) || fs.existsSync(path.join(os.homedir(), AGENTS[id].home)));
}

/** POSIX single-quoting for a path in a hook command. */
export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export function hookEntry(id, shim = shimPath()) {
  const command = `${shq(shim)} ${AGENTS[id].mode}`;
  return id === 'claude_code' ? { type: 'command', command, asyncRewake: true, timeout: 1800 } : { type: 'command', command, timeout: 15 };
}

/** The agent's SessionStart hook, when it has one (Claude Code: the product's holds at a session's start). */
export const startEntry = (id, shim = shimPath()) => (AGENTS[id].start ? { type: 'command', command: `${shq(shim)} ${AGENTS[id].start}`, timeout: 10 } : null);
/** The events our hooks sit on. */
const EVENTS = ['Stop', 'SessionStart'];

/** One of ours: a command that runs ~/.glow/hook. */
export const isOurs = (h) => !!h && typeof h === 'object' && typeof h.command === 'string' && /[/\\]\.glow[/\\]hook['"]?\s/.test(`${h.command} `);

/** The settings with our Stop hook and, given one, our SessionStart hook (each replacing any older one of ours; one no
 *  longer given goes); everything else untouched. */
export function withHook(settings, entry, start = null) {
  const s = { ...settings };
  if (s.hooks !== undefined && (typeof s.hooks !== 'object' || s.hooks === null || Array.isArray(s.hooks))) throw new Error('its "hooks" isn’t an object');
  const hooks = { ...(s.hooks ?? {}) };
  for (const e of EVENTS) if (hooks[e] !== undefined && !Array.isArray(hooks[e])) throw new Error(`its "hooks.${e}" isn’t a list`);
  hooks.Stop = [...stripOurs(hooks.Stop ?? []), { hooks: [entry] }];
  const starts = stripOurs(hooks.SessionStart ?? []);
  if (start) hooks.SessionStart = [...starts, { hooks: [start] }];
  else if (starts.length) hooks.SessionStart = starts;
  else delete hooks.SessionStart;
  s.hooks = hooks;
  return s;
}

/** The settings without our hooks; empty groups and an empty "hooks" go too. */
export function withoutHook(settings) {
  if (!settings?.hooks || typeof settings.hooks !== 'object' || !EVENTS.some((e) => Array.isArray(settings.hooks[e]))) return settings;
  const s = { ...settings, hooks: { ...settings.hooks } };
  for (const e of EVENTS) {
    if (!Array.isArray(s.hooks[e])) continue;
    const groups = stripOurs(s.hooks[e]);
    if (groups.length) s.hooks[e] = groups;
    else delete s.hooks[e];
  }
  if (!Object.keys(s.hooks).length) delete s.hooks;
  return s;
}

function stripOurs(groups) {
  return groups
    .map((g) => (g && typeof g === 'object' && Array.isArray(g.hooks) ? { ...g, hooks: g.hooks.filter((h) => !isOurs(h)) } : g))
    .filter((g) => !(g && typeof g === 'object' && Array.isArray(g.hooks) && g.hooks.length === 0));
}

const hasHookIn = (file) => {
  try {
    return hasHook(readJson(file));
  } catch {
    return false;
  }
};

export const hasHook = (settings) => Array.isArray(settings?.hooks?.Stop) && settings.hooks.Stop.some((g) => Array.isArray(g?.hooks) && g.hooks.some(isOurs));

/** The file's JSON ({} when missing). Throws when it exists but isn't a JSON object, so it's never clobbered. */
export function readJson(file) {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) return {};
  const v = JSON.parse(text);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('it isn’t a JSON object');
  return v;
}

/**
 * Write next to the original with its mode kept. The original is copied to <file>.before-glow once, and only while it
 * has no Glow hook (so the backup is always the file as it was before Glow). A symlinked settings file (dotfiles) is
 * written through to its target, so the link stays a link.
 */
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  let mode = 0o644;
  if (fs.existsSync(target)) {
    mode = fs.statSync(target).mode & 0o777;
    const backup = `${file}.before-glow`;
    if (!fs.existsSync(backup) && !hasHookIn(target)) fs.copyFileSync(target, backup);
  }
  writeFileAtomic(target, `${JSON.stringify(value, null, 2)}\n`, mode);
}

export function install(id) {
  const file = settingsFile(id);
  writeJson(file, withHook(readJson(file), hookEntry(id), startEntry(id)));
  return file;
}

export function uninstall(id) {
  const file = settingsFile(id);
  if (!fs.existsSync(file)) return null;
  const before = readJson(file);
  const after = withoutHook(before);
  if (JSON.stringify(after) === JSON.stringify(before)) return null;
  writeJson(file, after);
  return file;
}

export const installed = (id) => {
  try {
    return hasHook(readJson(settingsFile(id)));
  } catch {
    return false;
  }
};

// ---------- the /glow plugin ----------

export const marketplacePath = () => path.join(dir(), 'marketplace');
const PLUGIN = 'glow@glow';
const pluginSteps = (id) => ({
  add: [['plugin', 'marketplace', 'add', marketplacePath()], id === 'codex' ? ['plugin', 'add', PLUGIN] : ['plugin', 'install', PLUGIN]],
  remove: [[...(id === 'codex' ? ['plugin', 'remove'] : ['plugin', 'uninstall']), PLUGIN], ['plugin', 'marketplace', 'remove', 'glow']],
});

const agentCli = (id, args) =>
  execFileSync(AGENTS[id].bin, args, { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1024 * 1024 });

/** Adds (or, run again, refreshes) the plugin in this agent. Throws with the agent's own message when it can't. */
export function addPlugin(id) {
  for (const args of pluginSteps(id).add) {
    try {
      agentCli(id, args);
    } catch (e) {
      const why = e?.code === 'ENOENT' ? `${AGENTS[id].bin} isn’t on your PATH` : String(e?.stderr || e?.stdout || e?.message || '').trim().split('\n').pop();
      throw new Error(why || 'it failed');
    }
  }
}

/** Removes the plugin and its marketplace from this agent; true when the plugin was there. Never throws. */
export function removePlugin(id) {
  let removed = false;
  for (const [i, args] of pluginSteps(id).remove.entries()) {
    try {
      agentCli(id, args);
      if (i === 0) removed = true;
    } catch {
      // not there, or the agent isn't installed
    }
  }
  return removed;
}
