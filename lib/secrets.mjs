// The one table of secret shapes Glow masks: the CLI's mask() (a hook's reply, a run's transcript and report, before
// they leave this computer) and the server's scrubPii, maskKeys and secretIn (packages/core/src/scrub.ts) both use it.
// It lives here, as plain JS with no imports, because the CLI ships alone on npm; core imports this file. Key shapes
// follow .gitleaks.toml.

/** Site passwords a listing run's helper made (lib/sites.mjs newPassword: gs-xxxxx-xxxxx-xxxxx-xxxxx and
 *  gs!xxxxxxxxxxxxx, base58), and any first 10 or more characters of one: a field's maxlength keeps only a prefix. */
export const SITE_PASSWORDS = [
  /\bgs-[1-9A-HJ-NP-Za-km-z]{5}-[1-9A-HJ-NP-Za-km-z]{1,5}(?:-[1-9A-HJ-NP-Za-km-z]{1,5}){0,2}/g,
  /\bgs(?:![1-9A-HJ-NP-Za-km-z]{7,13}|%21[1-9A-HJ-NP-Za-km-z]{5,13})/g,
];

/** Known key and token shapes: the whole match goes. */
export const KEY_SHAPES = [
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g, // PEM, OpenSSH, PGP
  /\b(?:sk|rk|pk)_(?:live|test)_[0-9A-Za-z]{8,}/g, // Stripe
  /\bwhsec_[0-9A-Za-z+/=]{16,}/g, // webhook signing secrets
  /\bsk-or-v1-[0-9a-f]{16,}/g, // OpenRouter
  /\bsk-(?:ant-|proj-)?[0-9A-Za-z_-]{20,}/g, // Anthropic, OpenAI
  /\bgithub_pat_[0-9A-Za-z_]{20,}/g,
  /\bgh[pousr]_[0-9A-Za-z]{20,}/g,
  /\bglpat-[0-9A-Za-z_-]{20,}/g, // GitLab
  /\bphx_[0-9A-Za-z]{20,}/g, // PostHog personal (phc_ project keys are public)
  /\bGOCSPX-[0-9A-Za-z_-]{20,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bya29\.[0-9A-Za-z_.-]{20,}/g, // Google
  /\bEAA[0-9A-Za-z]{40,}/g, // Meta
  /\bxox[abposr]-[0-9A-Za-z-]{10,}/g, // Slack tokens
  /\bhooks\.slack\.com\/(?:services|workflows|triggers)\/[0-9A-Za-z/_-]{8,}/g, // Slack webhooks
  /\bdiscord(?:app)?\.com\/api\/webhooks\/[0-9A-Za-z/_-]{8,}/g, // Discord webhooks
  /\b\d{8,10}:AA[0-9A-Za-z_-]{30,}/g, // Telegram bots
  /\bhf_[0-9A-Za-z]{30,}/g, // Hugging Face
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, // AWS key id
  /\bSK[0-9a-f]{32}\b/g, // Twilio API key
  /\bSG\.[0-9A-Za-z_-]{16,}\.[0-9A-Za-z_-]{16,}/g, // SendGrid
  /\bnpm_[0-9A-Za-z]{30,}/g,
  /\bshp(?:at|ss|ca|pa)_[0-9a-fA-F]{20,}/g, // Shopify
  /\beyJ[0-9A-Za-z_-]{8,}\.[0-9A-Za-z_-]{8,}\.[0-9A-Za-z_-]{8,}/g, // JWT
  /\bglowc?_[0-9A-Za-z_-]{40,}/g, // Glow workspace and computer keys
  /\bfbadv_[0-9A-Za-z_-]{16,}/g, // Freebuff advertiser keys (the runner's can pause and resume campaigns)
  ...SITE_PASSWORDS,
];

/** A bare AWS secret access key: 40 characters of both cases and digits (a git sha is lower-case hex). */
const AWS_SECRET = /(?<![0-9A-Za-z/+=])[0-9A-Za-z/+]{40}(?![0-9A-Za-z/+=])/g;
const awsSecret = (m) => /[a-z]/.test(m) && /[A-Z]/.test(m) && /\d/.test(m);

/** A name that says it holds a secret, in any case and with any prefix: password, DB_PASSWORD, dbPassword, accessToken,
 *  x-auth-token, SECRET_KEY, apiSecret, client_secret, credentials. Starts after a delimiter, so it's one pass a word. */
const LABEL = String.raw`(?<![0-9A-Za-z_-])[0-9A-Za-z_-]*?(?:api[_ -]?key|secret(?:[_ -]?key)?|token|password|passwd|pwd|access[_ -]?key|private[_ -]?key|auth(?:orization)?|credentials?)`;
/** `label: "a quoted value, spaces and all"`. */
export const LABELLED_QUOTED = new RegExp(String.raw`(${LABEL}["']?\s*[:=]\s*)(["'])([^"'\n]{4,})\2`, 'gi');
/** `label = value`, `"label": value`, `Authorization: Token value`: the label stays, the value goes. */
export const LABELLED = new RegExp(String.raw`(${LABEL}["']?\s*[:=]\s*["']?(?:bearer\s+|basic\s+|token\s+)?)([^\s"',;&#[\]<>]{8,})`, 'gi');
export const BEARER = /\b(bearer\s+)([0-9A-Za-z._~+/-]{16,}=*)/gi;
/** A secret given as a flag: --password X, --token=X, -password X. */
const FLAG = /((?:^|\s)--?(?:password|passwd|token|secret|api[_-]?key|(?:auth|access)[_-]?token)(?:=|\s+))(["']?)([^\s"']{4,})\2/gi;
/** mysql -pSECRET: the password glued to -p. */
const MYSQL_P = /(\b(?:mysql|mysqldump|mysqladmin|mariadb(?:-dump)?)\b[^\n]*?\s-p)([^\s"']+)/g;
/** user:password@ in a URL of any scheme, the password up to the last @ before the host (it may hold @ or /). */
const URL_CREDS = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/@:]*:\S*@(?=[0-9A-Za-z.-]+(?::\d+)?(?:[/?#\s"'`)]|$))/gi;
/** curl's -u user:password. */
const USER_PASS = /((?:^|\s)(?:-u|--user)[=\s]+["']?[^\s"':]+:)[^\s"']+/g;
/** An environment variable named like a secret, set: PGPASSWORD=…, GH_TOKEN="…", AWS_SECRET_ACCESS_KEY=… */
const ENV_SECRET = /\b([A-Z][A-Z0-9_]*(?:PASS|PASSWD|PASSWORD|PWD|TOKEN|SECRET|KEY|CREDENTIALS?)[A-Z0-9_]*)=("[^"\n]*"|'[^'\n]*'|[^\s"']+)/g;
/** A value that names a secret instead of holding one: $VAR, ${VAR}, {{var}}, PINTEREST_CAPI_TOKEN, process.env.X, xxxxxx. */
export const PLACEHOLDER = /^`?(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\{\{[^}]*\}\}|[A-Z][A-Z_]+|process\.env\.\w+|x{6,}|\*{4,}|\.{3,}|<[^>]*>|\[(?:masked|key)\])[`.,;:)]*$/;
const real = (v) => !PLACEHOLDER.test(v);

/** `text` with every secret in it replaced by `mark`, and nothing else changed. Idempotent. */
export function maskSecrets(text, mark) {
  let s = String(text);
  for (const re of KEY_SHAPES) s = s.replace(re, mark);
  return s
    .replace(AWS_SECRET, (m) => (awsSecret(m) ? mark : m))
    .replace(LABELLED_QUOTED, (all, label, q, v) => (real(v) ? `${label}${q}${mark}${q}` : all))
    .replace(LABELLED, (all, label, v) => (real(v) ? `${label}${mark}` : all))
    .replace(BEARER, (all, b, v) => (real(v) ? `${b}${mark}` : all))
    .replace(FLAG, (all, flag, q, v) => (real(v) ? `${flag}${q}${mark}${q}` : all))
    .replace(MYSQL_P, `$1${mark}`)
    .replace(ENV_SECRET, `$1=${mark}`)
    .replace(URL_CREDS, `$1${mark}@`)
    .replace(USER_PASS, `$1${mark}`);
}
