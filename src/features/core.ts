import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../env";
import type { Settings } from "../db";
import { sendChat } from "../kick";
import { notifyOverlay } from "../tts";
import { HttpError, json } from "../http";
import type { ApiCtx, BaseCtx, ChatCtx, CommandDef, Feature, KickEvent } from "./types";
import { FEATURES } from "./index";

export function makeBaseCtx(env: Env, sb: SupabaseClient, settings: Settings, feature: string): BaseCtx {
  return {
    env,
    sb,
    settings,
    async say(text: string) {
      try {
        await sendChat(sb, env, text);
      } catch (e) {
        console.error(`[${feature}] say failed:`, (e as Error).message);
      }
    },
    async pushOverlay(state: unknown) {
      await notifyOverlay(env, settings.overlay_key, "feature", { name: feature, state: state ?? null });
    },
  };
}

export interface ChatInfo {
  userId: number;
  username: string;
  isBroadcaster: boolean;
  isMod: boolean;
  isSubscriber: boolean;
  messageId: string;
  content: string;
}

export function makeChatCtx(env: Env, sb: SupabaseClient, settings: Settings, feature: string, info: ChatInfo): ChatCtx {
  const base = makeBaseCtx(env, sb, settings, feature);
  return {
    ...base,
    ...info,
    async reply(text: string) {
      try {
        await sendChat(sb, env, text, info.messageId);
      } catch (e) {
        console.error(`[${feature}] reply failed:`, (e as Error).message);
      }
    },
  };
}

/** Finds a feature command by name or alias. */
export function findCommand(name: string): { feature: Feature; command: CommandDef } | null {
  for (const feature of FEATURES) {
    for (const command of feature.commands ?? []) {
      if (command.name === name || command.aliases?.includes(name)) return { feature, command };
    }
  }
  return null;
}

/** Every command name/alias used by features (so TTS voices can't take them). */
export function featureCommandNames(): string[] {
  return FEATURES.flatMap((f) => (f.commands ?? []).flatMap((c) => [c.name, ...(c.aliases ?? [])]));
}

/** Help lines for !commands (only public commands). */
export function featureHelp(): string[] {
  return FEATURES.flatMap((f) => (f.commands ?? []).filter((c) => c.help && !c.modOnly).map((c) => c.help!));
}

/** Lets features see every message before routing (e.g. giveaway claims). */
export async function runOnAnyMessage(env: Env, sb: SupabaseClient, settings: Settings, info: ChatInfo) {
  await Promise.all(
    FEATURES.filter((f) => f.onAnyMessage).map(async (f) => {
      try {
        await f.onAnyMessage!(makeChatCtx(env, sb, settings, f.name, info));
      } catch (e) {
        console.error(`[${f.name}] onAnyMessage failed:`, (e as Error).message);
      }
    }),
  );
}

/** Gives the message to each feature's onChat until one uses it. */
export async function runOnChat(env: Env, sb: SupabaseClient, settings: Settings, info: ChatInfo): Promise<string | null> {
  for (const feature of FEATURES) {
    if (!feature.onChat) continue;
    try {
      const used = await feature.onChat(makeChatCtx(env, sb, settings, feature.name, info));
      if (used) return feature.name;
    } catch (e) {
      console.error(`[${feature.name}] onChat failed:`, (e as Error).message);
    }
  }
  return null;
}

/** Passes a follow/sub/gift/kicks/live event to every feature. */
export async function runOnEvent(env: Env, sb: SupabaseClient, settings: Settings, event: KickEvent) {
  await Promise.all(
    FEATURES.filter((f) => f.onEvent).map(async (f) => {
      try {
        await f.onEvent!(makeBaseCtx(env, sb, settings, f.name), event);
      } catch (e) {
        console.error(`[${f.name}] onEvent failed:`, (e as Error).message);
      }
    }),
  );
}

/** Runs every feature's timer job. Errors in one feature don't stop the others. */
export async function runTicks(env: Env, sb: SupabaseClient, settings: Settings) {
  await Promise.all(
    FEATURES.filter((f) => f.tick).map(async (f) => {
      try {
        await f.tick!(makeBaseCtx(env, sb, settings, f.name));
      } catch (e) {
        console.error(`[${f.name}] tick failed:`, (e as Error).message);
      }
    }),
  );
}

/** Current overlay state of every feature: { polls: {...} | null, ... } */
export async function allOverlayStates(env: Env, sb: SupabaseClient, settings: Settings) {
  const out: Record<string, unknown> = {};
  await Promise.all(
    FEATURES.map(async (f) => {
      if (!f.overlayState) return;
      try {
        out[f.name] = (await f.overlayState(makeBaseCtx(env, sb, settings, f.name))) ?? null;
      } catch (e) {
        console.error(`[${f.name}] overlayState failed:`, (e as Error).message);
        out[f.name] = null;
      }
    }),
  );
  return out;
}

/** Dashboard API: /api/f/<feature>/<subpath>. Caller already checked it's the streamer. */
export async function handleFeatureApi(
  req: Request,
  env: Env,
  sb: SupabaseClient,
  settings: Settings,
  path: string,
): Promise<Response> {
  const m = path.match(/^\/api\/f\/([a-z0-9_-]+)\/?(.*)$/);
  const feature = m && FEATURES.find((f) => f.name === m[1]);
  if (!m || !feature?.api) throw new HttpError(404, "Not found");
  const body = req.method === "GET" || req.method === "HEAD" ? {} : await req.json().catch(() => ({}));
  const ctx: ApiCtx = { ...makeBaseCtx(env, sb, settings, feature.name), req, url: new URL(req.url), body };
  const res = await feature.api(ctx, req.method, m[2] || "");
  return res ?? json({ error: "Not found" }, 404);
}
