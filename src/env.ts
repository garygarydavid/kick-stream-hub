export interface Env {
  ASSETS: Fetcher;
  SUPABASE_URL: string;
  /** Public key (sb_publishable_... or the legacy "anon" key). Safe in the browser. */
  SUPABASE_PUBLISHABLE_KEY: string;
  /** Secret key (sb_secret_... or the legacy "service_role" key). Server only. */
  SUPABASE_SECRET_KEY: string;
  /** Only this email can use the dashboard. */
  ADMIN_EMAIL: string;
  KICK_CLIENT_ID: string;
  KICK_CLIENT_SECRET: string;
  /** Fish Audio API key (Secret). */
  FISH_API_KEY: string;
  /** Shared with the TEN game Worker (Secret): signs "Sign in with Kick" tickets. See tenlink.ts. */
  TEN_LINK_SECRET?: string;
  /** Optional: origins TEN runs on, comma separated (default in tenlink.ts). */
  TEN_ORIGINS?: string;
}
