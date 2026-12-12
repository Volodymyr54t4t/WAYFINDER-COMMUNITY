CREATE TABLE IF NOT EXISTS lun_accessibility_records (
  id BIGSERIAL PRIMARY KEY,
  source_resource TEXT NOT NULL,
  source_record_id TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  locality TEXT NOT NULL DEFAULT 'Житомир',
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  source_rating NUMERIC,
  rating_authority TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  source_updated_at DATE,
  source_url TEXT NOT NULL,
  geometry JSONB NOT NULL,
  assessment JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_properties JSONB NOT NULL DEFAULT '{}'::jsonb,
  dataset_snapshot TEXT NOT NULL DEFAULT '2025-12',
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_resource, source_record_id)
);

CREATE INDEX IF NOT EXISTS lun_accessibility_location_idx
  ON lun_accessibility_records(latitude, longitude) WHERE is_current;
CREATE INDEX IF NOT EXISTS lun_accessibility_kind_idx
  ON lun_accessibility_records(kind) WHERE is_current;
CREATE INDEX IF NOT EXISTS lun_accessibility_locality_idx
  ON lun_accessibility_records(locality) WHERE is_current;

