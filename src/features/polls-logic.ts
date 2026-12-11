/** Pure helpers for polls (parsing, winners, chat messages). Unit tested in test/polls.test.ts. */

export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 6;
export const POLL_MAX_QUESTION = 200;
export const POLL_MAX_OPTION = 80;
export const POLL_MIN_SECONDS = 10;
export const POLL_MAX_SECONDS = 3600;
/** How long the result stays on the overlay after a poll ends. */
export const POLL_RESULT_SECONDS = 15;

export interface PollJson {
  id: number;
  question: string;
  options: string[];
  counts: number[];
  total: number;
  status: "open" | "ended" | "canceled";
  duration_seconds: number | null;
  created_by: string;
  created_at: string;
  ends_at: string | null;
  ended_at: string | null;
  winners: number[];
  now?: string;
}

export interface PollInput {
  question: string;
  options: string[];
  durationSeconds: number | null;
}

/**
 * Parses a duration like "60s", "90", "2m", "1m30s", "1:30", "5 min". Returns seconds or null if not a duration.
 * A bare number is seconds.
 */
export function parseDuration(text: string): number | null {
  const s = text.trim().toLowerCase();
  if (!s) return null;
  let m = s.match(/^(\d{1,4})$/);
  if (m) return Number(m[1]);
  m = s.match(/^(\d{1,3}):([0-5]\d)$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = s.match(/^(?:(\d{1,3})\s*(?:m|min|mins|minute|minutes))?\s*(?:(\d{1,4})\s*(?:s|sec|secs|second|seconds))?$/);
  if (m && (m[1] || m[2])) return Number(m[1] || 0) * 60 + Number(m[2] || 0);
  return null;
}

/** Duration that needs a unit (used for the last part of !poll so "1 | 2 | 3" stays options). */
function parseChatDuration(text: string): number | null {
  const s = text.trim().toLowerCase();
  if (/^\d+$/.test(s)) return null;
  return parseDuration(s);
}

/** Validates poll input. Returns a plain-language error, or null when it's fine. */
export function validatePoll(input: PollInput): string | null {
  const q = input.question.trim();
  if (!q) return "Type a question.";
  if (q.length > POLL_MAX_QUESTION) return `The question is too long (max ${POLL_MAX_QUESTION} characters).`;
  const opts = input.options.map((o) => o.trim());
  if (opts.length < POLL_MIN_OPTIONS) return `Add at least ${POLL_MIN_OPTIONS} options.`;
  if (opts.length > POLL_MAX_OPTIONS) return `A poll can have at most ${POLL_MAX_OPTIONS} options.`;
  if (opts.some((o) => !o)) return "One of the options is empty.";
  if (opts.some((o) => o.length > POLL_MAX_OPTION)) return `Options can be at most ${POLL_MAX_OPTION} characters.`;
  const lower = opts.map((o) => o.toLowerCase());
  if (new Set(lower).size !== lower.length) return "Two options are the same.";
  const d = input.durationSeconds;
  if (d !== null && (!Number.isInteger(d) || d < POLL_MIN_SECONDS || d > POLL_MAX_SECONDS)) {
    return "The timer must be between 10 seconds and 60 minutes (or no timer).";
  }
  return null;
}

/**
 * Parses "!poll Question? | option 1 | option 2 [| 60s]" (rest = text after !poll).
 * Returns the poll or an error string.
 */
export function parsePollCommand(rest: string): PollInput | string {
  const usage = "Usage: !poll Question? | option 1 | option 2 [| 60s]";
  const parts = rest.split("|").map((p) => p.trim());
  if (parts.length < 3) return usage;
  let durationSeconds: number | null = null;
  const last = parts[parts.length - 1];
  const d = parseChatDuration(last);
  if (d !== null && parts.length >= 4) {
    durationSeconds = d;
    parts.pop();
  }
  const [question, ...options] = parts;
  const input = { question, options: options.filter((o) => o !== ""), durationSeconds };
  if (!question) return usage;
  return validatePoll(input) ?? input;
}

/** A chat message that is just a number (e.g. "2" or " 3 "). Returns the number or null. */
export function parseBareVote(content: string): number | null {
  const m = content.match(/^\s*#?(\d{1,2})\s*$/);
  return m ? Number(m[1]) : null;
}

/** Parses the argument of !vote ("2", "#2"). */
export function parseVoteArg(arg: string | undefined): number | null {
  if (!arg) return null;
  const m = arg.trim().match(/^#?(\d{1,3})[.)]?$/);
  return m ? Number(m[1]) : null;
}

/** 1-based option numbers with the most votes (empty when nobody voted). */
export function pollWinners(counts: number[]): number[] {
  const top = Math.max(0, ...counts);
  if (top === 0) return [];
  return counts.flatMap((c, i) => (c === top ? [i + 1] : []));
}

/** Whole-number percentages. */
export function pollPercents(counts: number[]): number[] {
  const total = counts.reduce((a, b) => a + b, 0);
  return counts.map((c) => (total ? Math.round((c / total) * 100) : 0));
}

export function formatDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m}m${s}s` : `${m} min`;
}

function clip(text: string, max = 500): string {
  return text.length <= max ? text : text.slice(0, max - 1) + "…";
}

/** Chat announcement when a poll starts. */
export function pollStartMessage(p: Pick<PollJson, "question" | "options" | "duration_seconds">): string {
  const n = p.options.length;
  const opts = p.options.map((o, i) => `${i + 1}) ${o}`).join(" ");
  const timer = p.duration_seconds ? ` (${formatDuration(p.duration_seconds)})` : "";
  const how = ` | Vote with !vote 1-${n} or type the number${timer}`;
  const head = clip(`Poll: ${p.question} ${opts}`, 500 - how.length);
  return head + how;
}

/** Chat announcement when a poll ends (handles no votes and ties). */
export function pollResultMessage(p: Pick<PollJson, "question" | "options" | "counts">): string {
  const counts = p.counts;
  const total = counts.reduce((a, b) => a + b, 0);
  const winners = pollWinners(counts);
  const q = clip(p.question, 150);
  if (!total || !winners.length) return `Poll ended: ${q} No votes were cast.`;
  const pct = pollPercents(counts);
  const votes = (n: number) => `${n} vote${n === 1 ? "" : "s"}`;
  const totalTxt = `${votes(total)} total.`;
  if (winners.length === 1) {
    const w = winners[0];
    return clip(`Poll ended: ${q} Winner: ${w}) ${p.options[w - 1]} with ${votes(counts[w - 1])} (${pct[w - 1]}%). ${totalTxt}`);
  }
  const names = winners.map((w) => `${w}) ${p.options[w - 1]}`);
  const list = names.length === 2 ? names.join(" and ") : names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
  return clip(`Poll ended: ${q} It's a tie between ${list} (${votes(counts[winners[0] - 1])} each). ${totalTxt}`);
}

/** Message for a !vote problem. */
export function voteErrorMessage(error: string, username: string, options?: number): string | null {
  switch (error) {
    case "no_poll":
      return `@${username} there's no poll running right now.`;
    case "closed":
      return `@${username} too late, the poll has ended.`;
    case "bad_option":
      return `@${username} pick a number from 1 to ${options ?? POLL_MAX_OPTIONS}, e.g. !vote 1`;
    default:
      return null;
  }
}

/**
 * What the overlay shows: the open poll, or a just-ended poll for POLL_RESULT_SECONDS. Canceled polls hide.
 * nowMs is the current time (server clock).
 */
export function pollOverlayState(p: PollJson | null, nowMs: number) {
  if (!p) return null;
  let hideAt: string | null = null;
  if (p.status === "canceled") return null;
  if (p.status === "ended") {
    if (!p.ended_at) return null;
    const hide = new Date(p.ended_at).getTime() + POLL_RESULT_SECONDS * 1000;
    if (hide <= nowMs) return null;
    hideAt = new Date(hide).toISOString();
  }
  return {
    id: p.id,
    question: p.question,
    options: p.options,
    counts: p.counts,
    total: p.total,
    status: p.status,
    ends_at: p.ends_at,
    ended_at: p.ended_at,
    hide_at: hideAt,
    winners: p.status === "ended" ? p.winners : [],
  };
}
export type PollOverlayState = NonNullable<ReturnType<typeof pollOverlayState>>;
