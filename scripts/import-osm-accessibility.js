require('dotenv').config();
const { pool } = require('../src/lib/db');

const bbox = { south: 50.10, west: 28.45, north: 50.40, east: 28.85 };
const overpass = process.env.OVERPASS_API_URL || 'https://overpass-api.de/api/interpreter';
const categories = ['amenity','shop','tourism','leisure','healthcare','public_transport','education','office','sport','social_facility','building','craft'];
const selector = `nwr[\"wheelchair\"~\"^(yes|limited|no)$\"](${bbox.south},${bbox.west},${bbox.north},${bbox.east});`;
const query = `[out:json][timeout:60];(${selector});out center meta;`;

function coordinates(element) {
  if (Number.isFinite(element.lat) && Number.isFinite(element.lon)) return [element.lat, element.lon];
  if (Number.isFinite(element.center?.lat) && Number.isFinite(element.center?.lon)) return [element.center.lat, element.center.lon];
  return null;
}

async function main() {
  const response = await fetch(overpass, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8', 'user-agent': 'WAYFINDER-COMMUNITY/1.0 (accessibility open-data import)' },
    body: new URLSearchParams({ data: query }),
    signal: AbortSignal.timeout(75000)
  });
  if (!response.ok) throw new Error(`OpenStreetMap Overpass returned HTTP ${response.status}.`);
  const data = await response.json();
  const elements = (data.elements || []).filter(element => {
    const point = coordinates(element);
    return point && ['yes','limited','no'].includes(element.tags?.wheelchair);
  });
  if (!elements.length) throw new Error('OpenStreetMap returned no named places with an explicit wheelchair tag in the Zhytomyr area; database was not changed.');

  const client = await pool.connect();
  let imported = 0;
  try {
    await client.query('BEGIN');
    for (const element of elements) {
      const [latitude,longitude] = coordinates(element);
      const tagKey = categories.find(key => element.tags[key]) || 'place';
      const placeType = tagKey === 'place' ? tagKey : `${tagKey}=${element.tags[tagKey]}`;
      await client.query(`INSERT INTO osm_accessibility_places(osm_type,osm_id,name,place_type,latitude,longitude,wheelchair_status,tags,osm_updated_at,last_seen_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,now())
        ON CONFLICT(osm_type,osm_id) DO UPDATE SET name=EXCLUDED.name,place_type=EXCLUDED.place_type,latitude=EXCLUDED.latitude,
          longitude=EXCLUDED.longitude,wheelchair_status=EXCLUDED.wheelchair_status,tags=EXCLUDED.tags,
          osm_updated_at=EXCLUDED.osm_updated_at,last_seen_at=now()`,
      [element.type,element.id,element.tags.name || `Без назви · ${placeType}`,placeType,latitude,longitude,element.tags.wheelchair,JSON.stringify(element.tags),element.timestamp || null]);
      imported++;
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  const counts = await pool.query(`SELECT wheelchair_status,count(*)::int AS count FROM osm_accessibility_places
    GROUP BY wheelchair_status ORDER BY wheelchair_status`);
  console.log(`Imported ${imported} OpenStreetMap features in the Zhytomyr area. Current database totals: ${JSON.stringify(counts.rows)}. OSM base timestamp: ${data.osm3s?.timestamp_osm_base || 'not supplied'}.`);
}

main().catch(error => {
  console.error('OpenStreetMap import failed:', error.code ? `[${error.code}] ${error.message}` : error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
