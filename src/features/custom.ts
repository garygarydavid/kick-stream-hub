import type { SupabaseClient } from "@supabase/supabase-js";
import { json, HttpError } from "../http";
import { BUILTIN_COMMANDS, cleanUsername, formatPoints } from "../commands";
import { featureCommandNames } from "./core";
import type { ChatCtx, Feature } from "./types";

/** Custom chat commands, managed from the dashboard or by mods with !addcom / !editcom / !delcom. */

export interface CustomCommand {
  name: string;
  response: string;
  mod_only: boolean;
  cooldown_seconds: number;
  enabled: boolean;
  uses: number;
  last_used_at: string | null;
  created_by: string | null;
  updated_at: string;
}

const NAME_RE = /^[a-z0-9_]{1,30}$/;
const MAX_RESPONSE = 450;
const MANAGE = ["addcom", "editcom", "delcom"];

/** "!Hype" / "hype" -> "hype"; null if it isn't a valid name. */
export function cleanName(raw: string | undefined): string | null {
  const n = String(raw ?? "").trim().replace(/^!/, "").toLowerCase();
  return NAME_RE.test(n) ? n : null;
}

/** Fills {user} {touser} {count} {points} {args} in a reply. */
export function fillVariables(
  template: string,
  v: { user: string; args: string[]; count: number; points?: number | null },
): string {
  const touser = v.args[0] ? cleanUsername(v.args[0]) : v.user;
  return template
    .replace(/\{user\}/gi, v.user)
    .replace(/\{touser\}/gi, touser)
    .replace(/\{count\}/gi, formatPoints(v.count))
    .replace(/\{points\}/gi, formatPoints(v.points ?? 0))
    .replace(/\{args\}/gi, v.args.join(" "))
    .slice(0, 480);
}

async function reservedNames(sb: SupabaseClient): Promise<Set<string>> {
  const { data } = await sb.from("tts_voices").select("command");
  return new Set([
    ...BUILTIN_COMMANDS,
    ...featureCommandNames(),
    ...MANAGE,
    ...((data ?? []) as { command: string }[]).map((v) => v.command),
  ]);
}

async function checkName(sb: SupabaseClient, raw: string | undefined): Promise<string> {
  const name = cleanName(raw);
  if (!name) throw new HttpError(400, "Command names use only letters, numbers and _ (max 30).");
  if ((await reservedNames(sb)).has(name)) throw new HttpError(400, `!${name} is already a built-in command.`);
  return name;
}

function cleanResponse(raw: unknown): string {
  const r = String(raw ?? "").trim();
  if (!r) throw new HttpError(400, "Write what the bot should say.");
  if (r.length > MAX_RESPONSE) throw new HttpError(400, `Keep the reply under ${MAX_RESPONSE} characters.`);
  return r;
}

async function list(sb: SupabaseClient): Promise<CustomCommand[]> {
  const { data, error } = await sb.from("custom_commands").select("*").order("name");
  if (error) throw new Error(error.message);
  return (data ?? []) as CustomCommand[];
}

/** Chat: !addcom !name reply / !editcom !name reply / !delcom !name (mods and gary only). */
async function manage(ctx: ChatCtx, action: string, args: string[], rest: string): Promise<string> {
  const at = `@${ctx.username}`;
  const usage = action === "delcom" ? "!delcom !name" : `!${action} !name what the bot says`;
  let name: string;
  try {
    name = await checkName(ctx.sb, args[0]);
  } catch (e) {
    return `${at} ${args[0] ? (e as Error).message : `Usage: ${usage}`}`;
  }
  if (action === "delcom") {
    const { data, error } = await ctx.sb.from("custom_commands").delete().eq("name", name).select("name");
    if (error) throw new Error(error.message);
    return data?.length ? `${at} Deleted !${name}.` : `${at} There's no !${name} command.`;
  }
  const response = rest.trim().slice(args[0].length).trim();
  let text: string;
  try {
    text = cleanResponse(response);
  } catch (e) {
    return `${at} ${(e as Error).message} Usage: ${usage}`;
  }
  if (action === "addcom") {
    const { error } = await ctx.sb
      .from("custom_commands")
      .insert({ name, response: text, created_by: ctx.username });
    if (error?.code === "23505") return `${at} !${name} already exists. Use !editcom to change it.`;
    if (error) throw new Error(error.message);
    return `${at} Added !${name}.`;
  }
  const { data, error } = await ctx.sb
    .from("custom_commands")
    .update({ response: text, updated_at: new Date().toISOString() })
    .eq("name", name)
    .select("name");
  if (error) throw new Error(error.message);
  return data?.length ? `${at} Updated !${name}.` : `${at} There's no !${name} command. Use !addcom to make it.`;
}

export const custom: Feature = {
  name: "custom",
  commands: MANAGE.map((name) => ({
    name,
    modOnly: true,
    help: name === "addcom" ? "!addcom / !editcom / !delcom (mods)" : undefined,
    run: (ctx: ChatCtx, args: string[], rest: string) => manage(ctx, name, args, rest),
  })),

  // Any "!word" that no other command handled: look it up.
  async onChat(ctx) {
    const m = /^!([a-z0-9_]{1,30})(?:\s+(.*))?$/i.exec(ctx.content.trim());
    if (!m) return false;
    const { data, error } = await ctx.sb.rpc("custom_command_use", { p_name: m[1].toLowerCase(), p_is_mod: ctx.isMod });
    if (error || !data) return false;
    const args = (m[2] ?? "").split(/\s+/).filter(Boolean);
    let points: number | null = null;
    if (/\{points\}/i.test(data.response)) {
      const r = await ctx.sb.from("viewers").select("points").eq("kick_user_id", ctx.userId).maybeSingle();
      points = r.data?.points ?? 0;
    }
    await ctx.reply(fillVariables(data.response, { user: ctx.username, args, count: Number(data.uses), points }));
    return true;
  },

  async api(ctx, method, subpath) {
    const path = subpath.replace(/\/+$/, "");
    if (method === "GET" && (path === "" || path === "list")) return json({ commands: await list(ctx.sb) });
    if (method === "POST" && path === "save") {
      const b = ctx.body ?? {};
      const original = b.original ? cleanName(b.original) : null;
      const name = original && cleanName(b.name) === original ? original : await checkName(ctx.sb, b.name);
      const cooldown = Math.floor(Number(b.cooldown_seconds ?? 5));
      if (!Number.isFinite(cooldown) || cooldown < 0 || cooldown > 3600) throw new HttpError(400, "Cooldown must be 0 to 3600 seconds.");
      const row = {
        name,
        response: cleanResponse(b.response),
        mod_only: Boolean(b.mod_only),
        cooldown_seconds: cooldown,
        enabled: b.enabled !== false,
        updated_at: new Date().toISOString(),
      };
      if (original && original !== name) {
        // Renamed: make the new one, then remove the old one.
        const { error } = await ctx.sb.from("custom_commands").insert({ ...row, created_by: "dashboard" });
        if (error?.code === "23505") throw new HttpError(400, `!${name} already exists.`);
        if (error) throw new Error(error.message);
        await ctx.sb.from("custom_commands").delete().eq("name", original);
      } else if (original) {
        const { error } = await ctx.sb.from("custom_commands").update(row).eq("name", name);
        if (error) throw new Error(error.message);
      } else {
        const { error } = await ctx.sb.from("custom_commands").insert({ ...row, created_by: "dashboard" });
        if (error?.code === "23505") throw new HttpError(400, `!${name} already exists.`);
        if (error) throw new Error(error.message);
      }
      return json({ commands: await list(ctx.sb) });
    }
    if (method === "POST" && path === "delete") {
      const name = cleanName(ctx.body?.name);
      if (!name) throw new HttpError(400, "Which command?");
      const { error } = await ctx.sb.from("custom_commands").delete().eq("name", name);
      if (error) throw new Error(error.message);
      return json({ commands: await list(ctx.sb) });
    }
    return null;
  },
};
