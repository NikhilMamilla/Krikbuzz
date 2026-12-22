-- M5 part A: placing a prediction in ONE round trip.
-- Before, the server held a pooled connection and a FOR SHARE lock on the match row across BEGIN, SELECT, INSERT, COMMIT
-- (four to five round trips, about 350 ms at 70 ms per query). Now the same steps run inside the database in one call.
-- The lock rule is unchanged (see predictions/store.ts for why it holds): the match row is locked FOR SHARE first, every
-- later statement of the function takes a fresh snapshot (READ COMMITTED, VOLATILE function), so a ball committed before
-- the lock was granted is always seen and refused.
--
-- The cricket constants are arguments, not literals, so packages/shared stays the only place that defines them.

-- Which over does a request mean, given where the match is? A pure function: the same rules as resolveTarget in
-- packages/shared/src/predictions.ts, and a test compares the two over every position and every request.
-- kind: 'ok' (t_* is the over to predict), 'locked' (an earlier over of the current innings), 'innings_inactive'.
CREATE OR REPLACE FUNCTION resolve_prediction_target(
  p_round int, p_innings int, p_legal_balls int,
  p_req_innings int, p_req_over int,
  p_balls_per_over int, p_last_over int
) RETURNS TABLE (kind text, t_round int, t_innings int, t_over int)
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  v_cur int := p_legal_balls / p_balls_per_over;                                 -- index of the over in progress
  v_next_round int := CASE WHEN p_innings = 2 THEN p_round + 1 ELSE p_round END;  -- the innings after this one
  v_next_innings int := CASE WHEN p_innings = 2 THEN 1 ELSE 2 END;
BEGIN
  IF p_req_over IS NULL OR p_req_over < 0 OR p_req_over > p_last_over OR p_req_innings IS NULL OR p_req_innings NOT IN (1, 2) THEN
    RAISE EXCEPTION 'invalid target' USING ERRCODE = '22023';
  END IF;

  IF p_req_innings = p_innings THEN
    IF p_req_over < v_cur THEN
      kind := 'locked';
    ELSE
      kind := 'ok'; t_round := p_round; t_innings := p_innings; t_over := p_req_over;
    END IF;
  ELSIF v_cur = p_last_over AND p_req_innings = v_next_innings AND p_req_over = 0 THEN
    kind := 'ok'; t_round := v_next_round; t_innings := v_next_innings; t_over := 0; -- over 0 of the next innings, open during the last over
  ELSE
    kind := 'innings_inactive';
  END IF;
  RETURN NEXT;
END;
$$;

-- Places one prediction. o_outcome: 'placed' (o_id and the target are set), 'match_not_found', 'locked',
-- 'innings_inactive' or 'already_predicted'. The caller turns the outcome into an HTTP status.
CREATE OR REPLACE FUNCTION place_prediction(
  p_user uuid, p_match text, p_innings int, p_over int, p_bucket text,
  p_balls_per_over int, p_last_over int
) RETURNS TABLE (o_outcome text, o_id bigint, o_round int, o_innings int, o_over int)
LANGUAGE plpgsql AS $$
DECLARE
  v_last_seq int;
  v_st jsonb;
  t record;
BEGIN
  -- Ball writes UPDATE this row, which needs it exclusively, so they cannot interleave with what follows.
  SELECT m.last_seq, m.sim_state -> 'st' INTO v_last_seq, v_st FROM matches m WHERE m.id = p_match FOR SHARE OF m;
  IF NOT FOUND THEN
    o_outcome := 'match_not_found'; RETURN NEXT; RETURN;
  END IF;

  -- positionOf in predictions/store.ts: no stored state means round 1, innings 1, no balls yet.
  SELECT * INTO t FROM resolve_prediction_target(
    COALESCE((v_st ->> 'round')::int, 1), COALESCE((v_st ->> 'innings')::int, 1), COALESCE((v_st ->> 'legalBalls')::int, 0),
    p_innings, p_over, p_balls_per_over, p_last_over);
  IF t.kind <> 'ok' THEN
    o_outcome := t.kind; RETURN NEXT; RETURN;
  END IF;

  -- NOT EXISTS runs in a statement that starts after the lock was granted, so it sees every committed ball.
  INSERT INTO predictions (user_id, match_id, round, innings, over_idx, bucket, placed_after_seq)
  SELECT p_user, p_match, t.t_round, t.t_innings, t.t_over, p_bucket, v_last_seq
  WHERE NOT EXISTS (
    SELECT 1 FROM balls b WHERE b.match_id = p_match AND b.round = t.t_round AND b.innings = t.t_innings AND b.over_idx = t.t_over)
  ON CONFLICT (user_id, match_id, round, innings, over_idx) DO NOTHING
  RETURNING id INTO o_id;

  IF o_id IS NOT NULL THEN
    o_outcome := 'placed'; o_round := t.t_round; o_innings := t.t_innings; o_over := t.t_over;
  ELSIF EXISTS (
    SELECT 1 FROM predictions p
    WHERE p.user_id = p_user AND p.match_id = p_match AND p.round = t.t_round AND p.innings = t.t_innings AND p.over_idx = t.t_over) THEN
    o_outcome := 'already_predicted';
  ELSE
    o_outcome := 'locked'; -- the over already has a ball
  END IF;
  RETURN NEXT;
END;
$$;
