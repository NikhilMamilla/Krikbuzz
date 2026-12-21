import type { Delivery, ExtraType } from './rules';

// Deterministic outcomes: the same (matchId, seq) always gives the same delivery,
// so tests are reproducible and a re-run after a crash writes the same ball.

function hashSeed(text: string): number {
  let h = 0x811c9dc5; // FNV-1a
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// mulberry32: small, fast, good enough for a simulator.
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Weighted<T> = ReadonlyArray<readonly [T, number]>;

function pick<T>(r: number, table: Weighted<T>): T {
  let acc = 0;
  for (const [value, weight] of table) {
    acc += weight;
    if (r < acc) return value;
  }
  return table[table.length - 1]![0];
}

const BAT_RUNS: Weighted<number> = [[0, 0.37], [1, 0.32], [2, 0.09], [3, 0.01], [4, 0.14], [6, 0.07]];
const WICKETS: Weighted<string> = [['bowled', 0.3], ['caught', 0.45], ['lbw', 0.15], ['run_out', 0.05], ['stumped', 0.05]];
const WIDE_RUNS: Weighted<number> = [[1, 0.91], [2, 0.07], [5, 0.02]]; // total wide runs including the penalty
const BYE_RUNS: Weighted<number> = [[1, 0.6], [2, 0.25], [4, 0.15]];
const LEG_BYE_RUNS: Weighted<number> = [[1, 0.8], [2, 0.15], [4, 0.05]];

// About 2.5% wides, 1.5% no-balls, 1% byes, 1.5% leg-byes; wickets on about 4.5% of legal balls.
const P_WIDE = 0.025;
const P_NO_BALL = 0.015;
const P_BYE = 0.01;
const P_LEG_BYE = 0.015;
const P_WICKET = 0.048; // of the remaining legal deliveries off the bat

export function generateDelivery(matchId: string, seq: number): Delivery {
  const rand = prng(hashSeed(`${matchId}:${seq}`));
  const kind = rand();
  const noWicket = (type: ExtraType | null, runs: number, runsBat: number): Delivery => ({ runsBat, extra: { type, runs }, wicket: null });

  if (kind < P_WIDE) return noWicket('wide', pick(rand(), WIDE_RUNS), 0);
  if (kind < P_WIDE + P_NO_BALL) return noWicket('no_ball', 1, pick(rand(), BAT_RUNS));
  if (kind < P_WIDE + P_NO_BALL + P_BYE) return noWicket('bye', pick(rand(), BYE_RUNS), 0);
  if (kind < P_WIDE + P_NO_BALL + P_BYE + P_LEG_BYE) return noWicket('leg_bye', pick(rand(), LEG_BYE_RUNS), 0);

  if (rand() < P_WICKET) {
    const wicketKind = pick(rand(), WICKETS);
    const runsBat = wicketKind === 'run_out' && rand() < 0.5 ? 1 : 0;
    return { runsBat, extra: { type: null, runs: 0 }, wicket: { kind: wicketKind } };
  }
  return noWicket(null, 0, pick(rand(), BAT_RUNS));
}
