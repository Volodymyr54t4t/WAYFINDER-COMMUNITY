require('dotenv').config();
const fs = require('node:fs/promises');
const path = require('node:path');
const { pool } = require('../src/lib/db');

const DATA = path.join(__dirname, '../data/lun-zhytomyr-oblast.geojson');
const DICTIONARIES = path.join(__dirname, '../data/lun-dictionaries.json');
const SNAPSHOT = '2025-12';
const BATCH_SIZE = 75;

function createAssessment(groups, dictionaries) {
  const categoryNames = new Map(dictionaries.categories.map(item => [String(item.id), item.title]));
  const criteriaNames = new Map(dictionaries.criteria.map(item => [String(item.id), item.title]));
  return (groups || []).map(group => ({
    id: String(group.id),
    title: categoryNames.get(String(group.id)) || 'Критерії доступності',
    criteria: (group.criteria || []).map(item => ({
      id: String(item.id),
      title: criteriaNames.get(String(item.id)) || 'Критерій з картки джерела',
      value: String(item.value || '')
    }))
  }));
}

function toRow(feature, dictionaries) {
  const p = feature.properties || {};
  const [longitude, latitude] = feature.geometry?.coordinates || [];
  const lat = Number(p.lat ?? latitude), lon = Number(p.lon ?? longitude);
  if (!p.id || !Number.isFinite(lat) || !Number.isFinite(lon) || !feature.geometry) {
    throw new Error(`Некоректна геометрія або ідентифікатор запису ЛУН: ${p.id ?? 'невідомий'}`);
  }
  let sourceUrl;
  try {
    sourceUrl = new URL(String(p.url || 'https://lun.ua/misto/barrier-free'));
    if (sourceUrl.protocol !== 'https:' || sourceUrl.hostname !== 'lun.ua') throw new Error('unknown host');
  } catch {
    throw new Error(`Недозволене посилання в записі ЛУН: ${p.id}`);
  }
  return [
    String(p.sourceResource || 'unknown'), String(p.id), String(p.title || p.kind || 'Об’єкт моніторингу').slice(0, 500),
    String(p.kind || '').slice(0, 160), String([p.addressThoroughfare, p.addressLocatorDesignator].filter(Boolean).join(', ')).slice(0, 500),
    String(p.addressPostName || 'Житомир').slice(0, 120), lat, lon,
    p.rating === null || p.rating === undefined || p.rating === '' ? null : Number(p.rating),
    String(p.ratingAuthority || '').slice(0, 160), String(p.notes || '').slice(0, 5000),
    p.updateDate || null, sourceUrl.href.slice(0, 1000),
    JSON.stringify(feature.geometry), JSON.stringify(createAssessment(p.categories, dictionaries)), JSON.stringify(p), SNAPSHOT
  ];
}

async function importDataset() {
  const [raw, rawDictionaries] = await Promise.all([fs.readFile(DATA, 'utf8'), fs.readFile(DICTIONARIES, 'utf8')]);
  const collection = JSON.parse(raw), dictionaries = JSON.parse(rawDictionaries);
  if (collection.type !== 'FeatureCollection' || !Array.isArray(collection.features) || collection.features.length < 4000) {
    throw new Error('Локальний набір ЛУН для Житомирської області відсутній або має неочікуваний формат.');
  }
  if (collection.features.some(feature => feature.properties?.addressAdminUnitL2 !== 'Житомирська область' || feature.geometry?.type !== 'Point')) {
    throw new Error('У регіональному наборі знайдено запис не з Житомирської області або непідтримувану геометрію.');
  }
  const rows = collection.features.map(feature => toRow(feature, dictionaries));
  if (new Set(rows.map(row => `${row[0]}:${row[1]}`)).size !== rows.length) throw new Error('У наборі знайдені дублікати зовнішніх ID.');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE lun_accessibility_records SET is_current=FALSE');
    for (let offset = 0; offset < rows.length; offset += BATCH_SIZE) {
      const batch = rows.slice(offset, offset + BATCH_SIZE), values = [], placeholders = [];
      batch.forEach((row, rowIndex) => {
        const first = rowIndex * row.length;
        values.push(...row);
        placeholders.push(`(${row.map((_, colIndex) => `$${first + colIndex + 1}`).join(',')},TRUE,now(),now())`);
      });
      await client.query(`INSERT INTO lun_accessibility_records (
        source_resource,source_record_id,title,kind,address,locality,latitude,longitude,source_rating,rating_authority,notes,
        source_updated_at,source_url,geometry,assessment,source_properties,dataset_snapshot,is_current,imported_at,last_seen_at
      ) VALUES ${placeholders.join(',')}
      ON CONFLICT (source_resource,source_record_id) DO UPDATE SET
        title=EXCLUDED.title,kind=EXCLUDED.kind,address=EXCLUDED.address,locality=EXCLUDED.locality,
        latitude=EXCLUDED.latitude,longitude=EXCLUDED.longitude,source_rating=EXCLUDED.source_rating,
        rating_authority=EXCLUDED.rating_authority,notes=EXCLUDED.notes,source_updated_at=EXCLUDED.source_updated_at,
        source_url=EXCLUDED.source_url,geometry=EXCLUDED.geometry,assessment=EXCLUDED.assessment,
        source_properties=EXCLUDED.source_properties,dataset_snapshot=EXCLUDED.dataset_snapshot,
        is_current=TRUE,imported_at=now(),last_seen_at=now()`, values);
    }
    await client.query('COMMIT');
    console.log(`Імпортовано ${rows.length} записів ЛУН для Житомирської області (${SNAPSHOT}); попередні записи збережені як неактуальні, без видалення.`);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

importDataset().catch(error => {
  console.error(`Імпорт ЛУН не виконано: ${error.message}`);
  process.exitCode = 1;
});
