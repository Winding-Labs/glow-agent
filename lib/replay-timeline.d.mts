// Types for replay-timeline.mjs (plain JS so the CLI ships alone; packages/integrations imports it).
export interface TimelineEvent { type: number; timestamp: number; data: any; window?: string }
export interface AppFrame { t: number; b64: string; mime: string; width: number; height: number }
export const FRAME: RegExp;
export function appFrames(events: readonly TimelineEvent[]): AppFrame[];
export function timelineOf(events: readonly TimelineEvent[], opts?: { frames?: number; resume?: number }): {
  kind: 'app' | 'web';
  start: string | null;
  duration_s: number;
  lines: string[];
  frames: (AppFrame & { at: string })[];
};
