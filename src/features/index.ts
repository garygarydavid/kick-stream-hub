import type { Feature } from "./types";
import { polls } from "./polls";
import { predictions } from "./predictions";
import { giveaways } from "./giveaways";
import { games } from "./games";

/** All stage 3 features, in the order their onChat handlers run. */
export const FEATURES: Feature[] = [polls, predictions, giveaways, games];
