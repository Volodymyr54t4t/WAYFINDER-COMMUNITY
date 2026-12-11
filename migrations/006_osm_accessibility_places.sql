CREATE TABLE IF NOT EXISTS osm_accessibility_places (
  id BIGSERIAL PRIMARY KEY,
  osm_type TEXT NOT NULL CHECK (osm_type IN ('node','way','relation')),
  osm_id BIGINT NOT NULL,
  name TEXT NOT NULL,
  place_type TEXT NOT NULL,
  latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  wheelchair_status TEXT NOT NULL CHECK (wheelchair_status IN ('yes','limited','no')),
  tags JSONB NOT NULL DEFAULT '{}'::jsonb,
  osm_updated_at TIMESTAMPTZ,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(osm_type,osm_id)
);

CREATE INDEX IF NOT EXISTS osm_accessibility_places_location_idx
  ON osm_accessibility_places(latitude,longitude);
CREATE INDEX IF NOT EXISTS osm_accessibility_places_status_idx
  ON osm_accessibility_places(wheelchair_status);
