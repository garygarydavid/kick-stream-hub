import type { BaseCtx, ChatCtx, Feature } from "./types";
import { HttpError, json } from "../http";
import {
  parseBareVote,
  parsePollCommand,
  parseVoteArg,
  pollOverlayState,
  pollResultMessage,
  pollStartMessage,
  validatePoll,
  voteErrorMessage,
  type PollInput,
  type PollJson,
} from "./polls-logic";

/** Polls: one open poll at a time, vote with !vote <n> or by typing the number. */

async function rpc<T>(ctx: BaseCtx, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await ctx.sb.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

async function currentPoll(ctx: BaseCtx): Promise<PollJson | null> {
  return (await rpc<PollJson | null>(ctx, "poll_current")) ?? null;
}

function serverNow(p: PollJson | null): number {
  const n = p?.now ? new Date(p.now).getTime() : NaN;
  return Number.isFinite(n) ? n : Date.now();
}

async function overlayStateOf(ctx: BaseCtx) {
  const p = await currentPoll(ctx);
  return pollOverlayState(p, serverNow(p));
}

async function push(ctx: BaseCtx) {
  await ctx.pushOverlay(await overlayStateOf(ctx));
}

type StartResult = { ok: true; poll: PollJson } | { ok: false; error: string };

const START_ERRORS: Record<string, string> = {
  already_open: "A poll is already running. End it first.",
  bad_question: "The question must be 1 to 200 characters.",
  bad_options: "A poll needs 2 to 6 options of up to 80 characters.",
  bad_duration: "The timer must be between 10 seconds and 60 minutes (or no timer).",
};

/** Starts a poll and announces it. Returns the poll or a plain-language error. */
async function startPoll(ctx: BaseCtx, input: PollInput, createdBy: string): Promise<PollJson | string> {
  const err = validatePoll(input);
  if (err) return err;
  // Close a poll whose timer already ran out, so it doesn't block the new one.
  await closeExpired(ctx);
  const r = await rpc<StartResult>(ctx, "poll_start", {
    p_question: input.question.trim(),
    p_options: input.options.map((o) => o.trim()),
    p_duration_seconds: input.durationSeconds,
    p_created_by: createdBy,
  });
  if (!r.ok) return START_ERRORS[r.error] ?? "Couldn't start the poll.";
  await ctx.say(pollStartMessage(r.poll));
  await push(ctx);
  return r.poll;
}

/** Ends (or cancels) the open poll. Announces the result. Returns the closed poll, or null if none was open. */
async function endPoll(ctx: BaseCtx, opts: { id?: number | null; cancel?: boolean; onlyExpired?: boolean } = {}) {
  const p = await rpc<PollJson | null>(ctx, "poll_end", {
    p_poll_id: opts.id ?? null,
    p_cancel: Boolean(opts.cancel),
    p_only_expired: Boolean(opts.onlyExpired),
  });
  if (!p) return null;
  // Only the caller that actually closed it gets here, so the result is announced once.
  await ctx.say(opts.cancel ? `Poll canceled: ${p.question.slice(0, 200)}` : pollResultMessage(p));
  await push(ctx);
  return p;
}

async function closeExpired(ctx: BaseCtx) {
  return endPoll(ctx, { onlyExpired: true });
}

type VoteResult = { ok: true; poll_id: number; changed: boolean } | { ok: false; error: string; options?: number };

async function vote(ctx: ChatCtx, option: number): Promise<VoteResult> {
  const r = await rpc<VoteResult>(ctx, "poll_vote", { p_user_id: ctx.userId, p_username: ctx.username, p_option: option });
  if (r.ok) {
    if (r.changed) await push(ctx);
  } else if (r.error === "closed") {
    // The timer ran out but the tick hasn't closed it yet: close it now.
    await closeExpired(ctx);
  }
  return r;
}

/** Refusals go through the shared command cooldown, so repeated !vote attempts can't flood chat. */
async function cooldownOk(ctx: ChatCtx): Promise<boolean> {
  if (ctx.isBroadcaster) return true;
  const { data } = await ctx.sb.rpc("try_use_command", { p_user_id: ctx.userId, p_username: ctx.username });
  return Boolean(data);
}

function toInt(v: unknown): number | null {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) ? n : null;
}

/** Reads {question, options, duration_seconds} from the dashboard. */
export function readPollBody(body: any): PollInput {
  if (!body || typeof body !== "object") throw new HttpError(400, "Missing poll details.");
  const question = typeof body.question === "string" ? body.question : "";
  if (!Array.isArray(body.options) || body.options.some((o: unknown) => typeof o !== "string")) {
    throw new HttpError(400, "Options must be a list of text.");
  }
  const options = (body.options as string[]).map((o) => o.trim()).filter((o) => o !== "");
  const raw = body.duration_seconds;
  let durationSeconds: number | null = null;
  if (raw !== null && raw !== undefined && raw !== "" && raw !== 0 && raw !== "0") {
    durationSeconds = toInt(raw);
    if (durationSeconds === null) throw new HttpError(400, "The timer must be a whole number of seconds.");
  }
  const input = { question, options, durationSeconds };
  const err = validatePoll(input);
  if (err) throw new HttpError(400, err);
  return input;
}

export const polls: Feature = {
  name: "polls",

  commands: [
    {
      name: "vote",
      aliases: ["v"],
      help: "!vote <number>",
      async run(ctx, args) {
        const n = parseVoteArg(args[0]);
        let msg: string | null;
        if (n === null) {
          const p = await currentPoll(ctx);
          msg = !p || p.status !== "open"
            ? voteErrorMessage("no_poll", ctx.username)
            : voteErrorMessage("bad_option", ctx.username, p.options.length);
        } else {
          const r = await vote(ctx, n);
          if (r.ok) return null; // the overlay shows it, no chat spam
          msg = voteErrorMessage(r.error, ctx.username, r.options);
        }
        return msg && (await cooldownOk(ctx)) ? msg : null;
      },
    },
    {
      name: "poll",
      modOnly: true,
      async run(ctx, _args, rest) {
        const parsed = parsePollCommand(rest);
        if (typeof parsed === "string") return `@${ctx.username} ${parsed}`;
        const r = await startPoll(ctx, parsed, ctx.username);
        if (typeof r === "string") return `@${ctx.username} ${r === START_ERRORS.already_open ? "A poll is already running. End it with !endpoll first." : r}`;
        return null; // the start announcement is enough
      },
    },
    {
      name: "endpoll",
      modOnly: true,
      async run(ctx) {
        const p = await endPoll(ctx);
        return p ? null : `@${ctx.username} there's no poll running.`;
      },
    },
  ],

  async onChat(ctx) {
    const n = parseBareVote(ctx.content);
    if (n === null || n < 1) return false;
    // Only take the message if a poll is open and the number is one of its options.
    const r = await rpc<VoteResult>(ctx, "poll_vote", { p_user_id: ctx.userId, p_username: ctx.username, p_option: n });
    if (r.ok) {
      if (r.changed) await push(ctx);
      return true;
    }
    if (r.error === "closed") await closeExpired(ctx);
    return false;
  },

  async api(ctx, method, subpath) {
    const path = subpath.replace(/\/+$/, "");
    if (method === "GET" && (path === "" || path === "state")) {
      const [p, hist] = await Promise.all([
        currentPoll(ctx),
        ctx.sb
          .from("polls")
          .select("id, question, options, duration_seconds, status, created_by, created_at, ended_at, results, total_votes, winners")
          .neq("status", "open")
          .order("id", { ascending: false })
          .limit(10),
      ]);
      if (hist.error) throw new Error(hist.error.message);
      return json({
        poll: p && p.status === "open" ? p : null,
        overlay: pollOverlayState(p, serverNow(p)),
        history: hist.data ?? [],
        now: p?.now ?? new Date().toISOString(),
      });
    }
    if (method === "POST" && path === "start") {
      const input = readPollBody(ctx.body);
      const r = await startPoll(ctx, input, "dashboard");
      if (typeof r === "string") throw new HttpError(400, r);
      return json({ poll: r });
    }
    if (method === "POST" && (path === "end" || path === "cancel")) {
      const id = ctx.body?.id === undefined || ctx.body?.id === null ? null : toInt(ctx.body.id);
      if (ctx.body?.id !== undefined && ctx.body?.id !== null && id === null) throw new HttpError(400, "Bad poll id.");
      const p = await endPoll(ctx, { id, cancel: path === "cancel" });
      if (!p) throw new HttpError(400, "There's no poll running.");
      return json({ poll: p });
    }
    return null;
  },

  async overlayState(ctx) {
    return overlayStateOf(ctx);
  },

  async tick(ctx) {
    await closeExpired(ctx);
  },
};
