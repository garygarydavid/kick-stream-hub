/** Splits "!points @bob" into { name: "points", args: ["@bob"] }. Returns null if not a command. */
export function parseCommand(content: string): { name: string; args: string[]; rest: string } | null {
  const text = content.trim();
  if (!text.startsWith("!")) return null;
  const m = text.match(/^!([A-Za-z0-9_]+)\s*([\s\S]*)$/);
  if (!m) return null;
  const rest = m[2].trim();
  return { name: m[1].toLowerCase(), args: rest ? rest.split(/\s+/) : [], rest };
}

/** Built-in command names. TTS voice commands (stage 2) may not use these. */
export const BUILTIN_COMMANDS = ["points", "top", "commands", "voices", "tts"];

export function cleanUsername(s: string): string {
  return s.replace(/^@/, "").trim();
}

export function formatPoints(n: number | string): string {
  return Number(n).toLocaleString("en-US");
}
