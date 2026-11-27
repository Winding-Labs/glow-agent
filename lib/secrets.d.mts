// Types for secrets.mjs (plain JS so the CLI ships alone; packages/core imports it).
export const KEY_SHAPES: RegExp[];
export const LABELLED: RegExp;
export const LABELLED_QUOTED: RegExp;
export const BEARER: RegExp;
export const PLACEHOLDER: RegExp;
export function maskSecrets(text: string, mark: string): string;
export const SITE_PASSWORDS: RegExp[];
