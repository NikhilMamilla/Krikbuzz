-- M4: what a prediction needs to be locked and settled provably.
-- placed_after_seq: the match's last_seq, read under a row lock, when the prediction was accepted. The first ball of the
-- predicted over must have a seq above it. Rows from before this column existed get 0 (the table was empty in production).
ALTER TABLE predictions ADD COLUMN IF NOT EXISTS placed_after_seq int NOT NULL DEFAULT 0;
ALTER TABLE predictions ALTER COLUMN placed_after_seq DROP DEFAULT;

ALTER TABLE predictions ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending';
ALTER TABLE predictions ADD COLUMN IF NOT EXISTS actual_runs int;
UPDATE predictions SET status = 'scored' WHERE settled_at IS NOT NULL AND status = 'pending';
ALTER TABLE predictions DROP CONSTRAINT IF EXISTS predictions_status_check;
ALTER TABLE predictions ADD CONSTRAINT predictions_status_check CHECK (status IN ('pending', 'scored', 'void'));

-- Leaderboard: one pass over a match's settled predictions.
CREATE INDEX IF NOT EXISTS predictions_match_user_idx ON predictions (match_id, user_id);
