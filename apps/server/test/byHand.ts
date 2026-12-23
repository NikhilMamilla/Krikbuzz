import type { Ball } from '@krikbuzz/shared';

// The same facts worked out from the ball list in plain code, on purpose without looking at how the SQL does it.
interface Bat { runs: number; balls: number; fours: number; sixes: number; out: string | null; order: number }
interface Bowl { balls: number; runs: number; wickets: number }
export function byHand(balls: Ball[]) {
  const bat = new Map<string, Bat>(); const bowl = new Map<string, Bowl>(); const over = new Map<number, { runs: number; wickets: number; bowler: string }>();
  const ex = { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 };
  const fow: { player: string; kind: string; runs: number; wickets: number; balls: number }[] = [];
  let runs = 0; let legal = 0; let stand = { runs: 0, balls: 0 };
  for (const b of balls) {
    runs += b.runsBat + b.extra.runs;
    if (b.legal) legal++;
    if (!bat.has(b.batter)) bat.set(b.batter, { runs: 0, balls: 0, fours: 0, sixes: 0, out: null, order: bat.size });
    const s = bat.get(b.batter)!;
    s.runs += b.runsBat;
    if (b.extra.type !== 'wide') s.balls++;
    if (b.runsBat === 4) s.fours++;
    if (b.runsBat === 6) s.sixes++;
    if (!bowl.has(b.bowler)) bowl.set(b.bowler, { balls: 0, runs: 0, wickets: 0 });
    const w = bowl.get(b.bowler)!;
    if (b.legal) w.balls++;
    w.runs += b.runsBat;
    switch (b.extra.type) {
      case 'wide': ex.wides += b.extra.runs; w.runs += b.extra.runs; break;
      case 'no_ball': ex.noBalls += b.extra.runs; w.runs += b.extra.runs; break;
      case 'bye': ex.byes += b.extra.runs; break;
      case 'leg_bye': ex.legByes += b.extra.runs; break;
    }
    ex.total += b.extra.runs;
    const o = over.get(b.over) ?? { runs: 0, wickets: 0, bowler: b.bowler };
    o.runs += b.runsBat + b.extra.runs;
    stand = { runs: stand.runs + b.runsBat + b.extra.runs, balls: stand.balls + (b.legal ? 1 : 0) };
    if (b.wicket) {
      o.wickets++;
      bat.get(b.wicket.player)!.out = b.wicket.kind;
      if (b.wicket.kind !== 'run_out') w.wickets++;
      fow.push({ player: b.wicket.player, kind: b.wicket.kind, runs, wickets: fow.length + 1, balls: legal });
      stand = { runs: 0, balls: 0 };
    }
    over.set(b.over, o);
  }
  return { runs, legal, wickets: fow.length, bat, bowl, over, ex, fow, stand };
}
