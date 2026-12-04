ALTER TABLE places ADD COLUMN IF NOT EXISTS submission_key UUID;
CREATE UNIQUE INDEX IF NOT EXISTS places_author_submission_key_idx
  ON places(created_by,submission_key) WHERE submission_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL CHECK (char_length(endpoint) BETWEEN 12 AND 2048),
  p256dh TEXT NOT NULL CHECK (char_length(p256dh) BETWEEN 80 AND 120),
  auth_secret TEXT NOT NULL CHECK (char_length(auth_secret) BETWEEN 16 AND 64),
  expiration_time BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(user_id,endpoint)
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions(user_id);
