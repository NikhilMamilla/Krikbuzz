-- When a subscription last got a wicket notification. A sender claims the subscriptions that are due by setting this in one
-- UPDATE, so nobody gets two within a minute, also while two processes run during a deploy.
ALTER TABLE push_subscriptions ADD COLUMN last_wicket_at timestamptz;
CREATE INDEX push_subscriptions_user_idx ON push_subscriptions (user_id);
