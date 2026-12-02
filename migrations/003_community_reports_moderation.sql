ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('member','moderator','admin'));

ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_category_check;
ALTER TABLE reports ADD CONSTRAINT reports_category_check CHECK (category IN (
  'sidewalk','crossing','construction','transport','other',
  'ramp_blocked','elevator_broken','sidewalk_blocked','missing_accessible_entry',
  'tactile_paving_damaged','crossing_blocked','accessibility_outdated','object_inaccurate'
));
ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_status_check;
UPDATE reports SET status=CASE status WHEN 'open' THEN 'new' WHEN 'reviewing' THEN 'review' ELSE status END;
ALTER TABLE reports ADD CONSTRAINT reports_status_check CHECK (status IN (
  'new','review','confirmed','handed_off','resolved','rejected','needs_info'
));
ALTER TABLE reports ALTER COLUMN status SET DEFAULT 'new';
ALTER TABLE reports ADD COLUMN IF NOT EXISTS address TEXT NOT NULL DEFAULT '' CHECK (char_length(address) <= 240);
ALTER TABLE reports ADD COLUMN IF NOT EXISTS submission_key UUID;
CREATE UNIQUE INDEX IF NOT EXISTS reports_author_submission_key_idx ON reports(created_by,submission_key) WHERE submission_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS reports_category_status_recent_idx ON reports(category,status,created_at DESC);

CREATE TABLE IF NOT EXISTS report_photos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  uploaded_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS report_photos_report_idx ON report_photos(report_id,created_at);

CREATE TABLE IF NOT EXISTS report_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('created','status_changed','moderation_note','reporter_reply')),
  status_from TEXT,
  status_to TEXT NOT NULL CHECK (status_to IN ('new','review','confirmed','handed_off','resolved','rejected','needs_info')),
  comment TEXT NOT NULL DEFAULT '' CHECK (char_length(comment) <= 2000),
  is_public BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS report_events_history_idx ON report_events(report_id,created_at);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  report_id UUID REFERENCES reports(id) ON DELETE CASCADE,
  event_id UUID REFERENCES report_events(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL CHECK (notification_type IN ('report_received','in_review','confirmed','handed_off','resolved','rejected','needs_info','moderator_reply')),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 140),
  body TEXT NOT NULL DEFAULT '' CHECK (char_length(body) <= 1000),
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(user_id,event_id)
);
CREATE INDEX IF NOT EXISTS notifications_inbox_idx ON notifications(user_id,read_at,created_at DESC);
