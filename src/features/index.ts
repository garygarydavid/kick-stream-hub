import type { Feature } from "./types";
import { polls } from "./polls";
import { predictions } from "./predictions";
import { giveaways } from "./giveaways";
import { games } from "./games";
import { daily } from "./daily";
import { leaderboard } from "./leaderboard";
import { hype } from "./hype";
import { custom } from "./custom";

/** All stage 3 features, in the order their onChat handlers run. */
// Giveaways first: its onChat only watches for winners claiming and never consumes a message.
// Custom commands last: only "!word" messages nothing else handled.
// Games before polls so a trivia answer that is a number isn't taken as a poll vote.
export const FEATURES: Feature[] = [giveaways, games, polls, predictions, daily, leaderboard, hype, custom];
