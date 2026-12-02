ALTER TABLE places DROP CONSTRAINT IF EXISTS places_category_check;
ALTER TABLE places ADD CONSTRAINT places_category_check CHECK (category IN (
  'ramp','elevator','accessible_entry','lowered_curb','tactile_paving','accessible_toilet','crossing','obstacle',
  'entrance','transport','health','culture','other'
));
ALTER TABLE places ADD COLUMN IF NOT EXISTS verification_status TEXT NOT NULL DEFAULT 'new'
  CHECK (verification_status IN ('new','review','confirmed','needs_update','rejected'));
ALTER TABLE places ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMPTZ;
ALTER TABLE places ADD COLUMN IF NOT EXISTS accessibility_features JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE reports ADD COLUMN IF NOT EXISTS place_id UUID REFERENCES places(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS places_category_status_idx ON places(category, verification_status);
CREATE INDEX IF NOT EXISTS reports_place_idx ON reports(place_id, created_at DESC) WHERE place_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS place_photos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  place_id UUID NOT NULL REFERENCES places(id) ON DELETE CASCADE,
  uploaded_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS place_photos_place_idx ON place_photos(place_id, created_at);
CREATE TABLE IF NOT EXISTS place_confirmations (
  place_id UUID NOT NULL REFERENCES places(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(place_id,user_id)
);
