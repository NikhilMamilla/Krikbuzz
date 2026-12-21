// Cricket constants and formulas shared by the simulator and the invariant checker,
// so both use one definition (D14).
export const BALLS_PER_OVER = 6;
export const OVERS_PER_INNINGS = 20;
export const MAX_LEGAL_BALLS = BALLS_PER_OVER * OVERS_PER_INNINGS;
export const MAX_WICKETS = 10;
export const MAX_BOWLER_OVERS = 4;

// "4.3" means four complete overs and three legal balls.
export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / BALLS_PER_OVER)}.${legalBalls % BALLS_PER_OVER}`;
}

// runs * 6 / legal balls, rounded to 2 places; 0 before the first legal ball.
export function computeRunRate(runs: number, legalBalls: number): number {
  if (legalBalls === 0) return 0;
  return Math.round(((runs * BALLS_PER_OVER) / legalBalls) * 100) / 100;
}
