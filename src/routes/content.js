const express = require('express');
const rateLimit = require('express-rate-limit');
const path = require('node:path');
const fs = require('node:fs/promises');
const { body, validationResult } = require('express-validator');
const { pool, query } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();
const { imageUpload, verifyImages, uploadDir } = require('../lib/image-upload');
const categoryValues = ['ramp','elevator','accessible_entry','lowered_curb','tactile_paving','accessible_toilet','crossing','obstacle','entrance','transport','health','culture','other'];
const verifyValues = ['new','review','confirmed','needs_update','rejected'];
const featureValues = ['step_free_entry','wide_entry','tactile_navigation','accessible_toilet','elevator','accessible_parking'];
const reportCategories = ['sidewalk','crossing','construction','transport','other','ramp_blocked','elevator_broken','sidewalk_blocked','missing_accessible_entry','tactile_paving_damaged','crossing_blocked','accessibility_outdated','object_inaccurate'];
const valid = async (req,res,next) => { const errors=validationResult(req); if(!errors.isEmpty()){ await require('../lib/image-upload').removeUploadedFiles(req); return res.status(400).json({error:errors.array()[0].msg}); } next(); };
const pointRules = [body('latitude').isFloat({min:-90,max:90}).withMessage('Перевірте широту.'),body('longitude').isFloat({min:-180,max:180}).withMessage('Перевірте довготу.')];
function parseFeatures(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') { try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : null; } catch { return null; } }
  return value === undefined ? [] : null;
}
function imageUrls(files = []) { return files.map(f => ({ id: f.id, url: f.file_path, createdAt: f.created_at })); }
const placeSelect = `SELECT p.id,p.created_by,p.name,p.category,p.description,p.address,p.latitude,p.longitude,p.accessibility,
  p.verification_status,p.last_verified_at,p.accessibility_features,p.created_at,u.display_name AS author,
  COALESCE((SELECT json_agg(json_build_object('id',ph.id,'file_path',ph.file_path,'created_at',ph.created_at) ORDER BY ph.created_at)
    FROM place_photos ph WHERE ph.place_id=p.id),'[]'::json) AS photos
  FROM places p JOIN users u ON u.id=p.created_by`;
async function savePlacePhotos(client, placeId, userId, files) {
  const saved = [];
  for (const file of files || []) {
    const { rows } = await client.query('INSERT INTO place_photos(place_id,uploaded_by,file_path) VALUES($1,$2,$3) RETURNING id,file_path,created_at', [placeId,userId,'/uploads/'+path.basename(file.filename)]);
    saved.push(rows[0]);
  }
  return saved;
}
function parseBbox(value) {
  if (!value) return null;
  const parts = String(value).split(',').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isFinite(n)) || parts[0] < -180 || parts[0] > 180 || parts[2] < -180 || parts[2] > 180 || parts[1] < -90 || parts[1] > 90 || parts[3] < -90 || parts[3] > 90 || parts[1] >= parts[3]) return false;
  return parts;
}

// Existing /api/places resource is extended for the accessibility map.
router.get('/places', async (req, res, next) => {
  try {
    const where = [], params = [];
    const bbox = parseBbox(req.query.bbox);
    if (bbox === false) return res.status(400).json({ error: 'Координати області карти некоректні.' });
    if (bbox) {
      const [west,south,east,north] = bbox;
      params.push(west,south,east,north);
      const lngCondition = west <= east ? `(p.longitude >= $1 AND p.longitude <= $3)` : `(p.longitude >= $1 OR p.longitude <= $3)`;
      where.push(`${lngCondition} AND p.latitude >= $2 AND p.latitude <= $4`);
    }
    if (req.query.category) {
      const categories = String(req.query.category).split(',');
      if (categories.some(value => !categoryValues.includes(value))) return res.status(400).json({ error: 'Невідома категорія об’єкта.' });
      params.push(categories); where.push(`p.category = ANY($${params.length}::text[])`);
    }
    if (req.query.status) {
      const statuses = String(req.query.status).split(',');
      if (statuses.some(value => !verifyValues.includes(value))) return res.status(400).json({ error: 'Невідомий статус перевірки.' });
      params.push(statuses); where.push(`p.verification_status = ANY($${params.length}::text[])`);
    }
    if (req.query.search) {
      const search = String(req.query.search).trim().slice(0, 120);
      params.push('%'+search.replace(/[\\%_]/g, '\\$&')+'%');
      where.push(`(p.name ILIKE $${params.length} ESCAPE E'\\\\' OR p.description ILIKE $${params.length} ESCAPE E'\\\\' OR p.address ILIKE $${params.length} ESCAPE E'\\\\')`);
    }
    const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit,10) || 250));
    params.push(limit);
    const { rows } = await query(`${placeSelect}${where.length?' WHERE '+where.join(' AND '):''} ORDER BY p.created_at DESC LIMIT $${params.length}`, params);
    res.json({ items: rows.map(p => ({ ...p, photos: imageUrls(p.photos) })), count: rows.length });
  } catch (error) { next(error); }
});
router.get('/open-data/places', async (req,res,next) => {
  try {
    const bbox=parseBbox(req.query.bbox),where=[],params=[];
    if(bbox===false)return res.status(400).json({error:'Координати області карти некоректні.'});
    if(bbox){const [west,south,east,north]=bbox;params.push(west,south,east,north);where.push(`${west<=east?'(longitude >= $1 AND longitude <= $3)':'(longitude >= $1 OR longitude <= $3)'} AND latitude >= $2 AND latitude <= $4`);}
    if(req.query.status){const statuses=String(req.query.status).split(',');if(statuses.some(value=>!['yes','limited','no'].includes(value)))return res.status(400).json({error:'Невідоме значення тегу доступності OpenStreetMap.'});params.push(statuses);where.push(`wheelchair_status = ANY($${params.length}::text[])`);}
    const limit=Math.min(500,Math.max(1,Number.parseInt(req.query.limit,10)||300));params.push(limit);
    const {rows}=await query(`SELECT osm_type,osm_id,name,place_type,latitude,longitude,wheelchair_status,tags,osm_updated_at,last_seen_at FROM osm_accessibility_places${where.length?' WHERE '+where.join(' AND '):''} ORDER BY name LIMIT $${params.length}`,params);
    res.set('Cache-Control','public, max-age=120');res.json({items:rows,count:rows.length,source:'OpenStreetMap',attribution:'© OpenStreetMap contributors · ODbL'});
  } catch(error) { next(error); }
});
router.get('/lun/metadata', async (req,res,next) => {
  try {
    const [summary,groups,statuses]=await Promise.all([
      query(`SELECT count(*)::int AS count,count(*) FILTER (WHERE is_current)::int AS current_count,
        max(imported_at) AS imported_at,max(source_updated_at) AS latest_observation FROM lun_accessibility_records`),
      query(`SELECT COALESCE(json_object_agg(kind,kind_count),'{}'::json) AS by_kind FROM
        (SELECT kind,count(*)::int AS kind_count FROM lun_accessibility_records WHERE is_current GROUP BY kind) counts`),
      query(`SELECT COALESCE(json_object_agg(rating_authority,status_count),'{}'::json) AS by_status FROM
        (SELECT rating_authority,count(*)::int AS status_count FROM lun_accessibility_records WHERE is_current GROUP BY rating_authority) statuses`)
    ]);
    const meta={...summary.rows[0],by_kind:groups.rows[0].by_kind,by_status:statuses.rows[0].by_status};
    res.set('Cache-Control','public, max-age=300');
    res.json({source:'Мапа безбар’єрності ЛУН / Міністерство розвитку громад та територій України',
      datasetUrl:'https://data.gov.ua/dataset/546b7215-44f3-42eb-bf16-f74c9883a0b8',
      license:'Creative Commons Attribution (CC BY)',licenseUrl:'http://www.opendefinition.org/licenses/cc-by',
      snapshot:'2025-12',count:meta.current_count,latestObservation:meta.latest_observation,
      importedAt:meta.imported_at,byKind:meta.by_kind,bySourceStatus:meta.by_status,
      note:'Зріз охоплює записи, у яких джерело вказує Житомирську область. Це офіційно оприлюднені оцінки, не підтвердження актуальності чи перевірка WAYFINDER COMMUNITY.'});
  } catch(error) { next(error); }
});
router.get('/lun/places', async (req,res,next) => {
  try {
    const where=['is_current=TRUE'],params=[];
    const bbox=parseBbox(req.query.bbox);
    if(bbox===false)return res.status(400).json({error:'Координати області карти некоректні.'});
    if(bbox){const [west,south,east,north]=bbox;params.push(west,south,east,north);where.push(`${west<=east?'(longitude >= $1 AND longitude <= $3)':'(longitude >= $1 OR longitude <= $3)'} AND latitude >= $2 AND latitude <= $4`);}
    if(req.query.kind){const kinds=String(req.query.kind).split(',').map(x=>x.trim()).filter(Boolean);if(kinds.length>20||kinds.some(x=>x.length>160))return res.status(400).json({error:'Перевірте фільтр категорій ЛУН.'});params.push(kinds);where.push(`kind = ANY($${params.length}::text[])`);}
    if(req.query.search){const search=String(req.query.search).trim().slice(0,120);params.push('%'+search.replace(/[\\%_]/g,'\\$&')+'%');where.push(`(title ILIKE $${params.length} ESCAPE E'\\\\' OR address ILIKE $${params.length} ESCAPE E'\\\\' OR kind ILIKE $${params.length} ESCAPE E'\\\\')`);}
    const limit=Math.min(6000,Math.max(1,Number.parseInt(req.query.limit,10)||6000));params.push(limit);
    const {rows}=await query(`SELECT source_resource,source_record_id,title,kind,address,locality,latitude,longitude,
      source_rating,rating_authority,notes,source_updated_at,source_url,geometry,assessment,dataset_snapshot
      FROM lun_accessibility_records WHERE ${where.join(' AND ')} ORDER BY kind,title LIMIT $${params.length}`,params);
    res.set('Cache-Control','public, max-age=300');
    res.json({items:rows,count:rows.length,source:'ЛУН / Мінрозвитку',snapshot:'2025-12',region:'Житомирська область'});
  } catch(error) { next(error); }
});
router.get('/places/:id([0-9a-fA-F-]{36})', async (req,res,next) => {
  try { const { rows }=await query(`${placeSelect} WHERE p.id=$1`,[req.params.id]); if(!rows[0])return res.status(404).json({error:'Об’єкт не знайдено.'});res.json({item:{...rows[0],photos:imageUrls(rows[0].photos)}}); }
  catch(error){next(error);}
});
router.post('/places', requireAuth, imageUpload.array('photos',5), verifyImages,
  body('name').trim().isLength({min:2,max:140}).withMessage('Назва має містити від 2 до 140 символів.'),
  body('category').isIn(categoryValues).withMessage('Оберіть категорію зі списку.'),
  body('description').optional().trim().isLength({max:2000}).withMessage('Опис має містити не більше 2000 символів.'),
  body('address').optional().trim().isLength({max:240}).withMessage('Адреса має містити не більше 240 символів.'),
  body('accessibility').optional().isIn(['accessible','partial','inaccessible','unknown']),
  body('submission_key').optional().isUUID().withMessage('Ключ надсилання некоректний.'),
  body('accessibility_features').custom(value => { const f=parseFeatures(value); return Array.isArray(f)&&f.length<=featureValues.length&&f.every(v=>featureValues.includes(v)); }).withMessage('Перевірте характеристики доступності.'),
  ...pointRules, valid, async (req,res,next) => {
    const client=await pool.connect();
    try {
      const features=parseFeatures(req.body.accessibility_features);
      await client.query('BEGIN');
      if(req.body.submission_key){
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[req.session.user.id,req.body.submission_key]);
        const existing=await client.query('SELECT id FROM places WHERE created_by=$1 AND submission_key=$2',[req.session.user.id,req.body.submission_key]);
        if(existing.rows[0]){
          await client.query('COMMIT');
          await Promise.all((req.files||[]).map(f=>fs.unlink(f.path).catch(()=>{})));
          const item=await query(`${placeSelect} WHERE p.id=$1`,[existing.rows[0].id]);
          return res.status(200).json({item:{...item.rows[0],photos:imageUrls(item.rows[0].photos)},duplicate:true});
        }
      }
      const {rows}=await client.query(`INSERT INTO places(created_by,name,category,description,address,latitude,longitude,accessibility,verification_status,accessibility_features,submission_key)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'new',$9::jsonb,$10) RETURNING id`,[req.session.user.id,req.body.name,req.body.category,req.body.description||'',req.body.address||'',req.body.latitude,req.body.longitude,req.body.accessibility||'unknown',JSON.stringify(features),req.body.submission_key||null]);
      await savePlacePhotos(client,rows[0].id,req.session.user.id,req.files);
      await client.query('COMMIT');
      const item=await query(`${placeSelect} WHERE p.id=$1`,[rows[0].id]);
      res.status(201).json({item:{...item.rows[0],photos:imageUrls(item.rows[0].photos)}});
    } catch(error) { await client.query('ROLLBACK').catch(()=>{}); await Promise.all((req.files||[]).map(f=>fs.unlink(f.path).catch(()=>{}))); next(error); }
    finally {client.release();}
  });
router.put('/places/:id([0-9a-fA-F-]{36})', requireAuth, imageUpload.array('photos',5), verifyImages,
  body('name').trim().isLength({min:2,max:140}).withMessage('Назва має містити від 2 до 140 символів.'),
  body('category').isIn(categoryValues), body('description').optional().trim().isLength({max:2000}),body('address').optional().trim().isLength({max:240}),
  body('accessibility').optional().isIn(['accessible','partial','inaccessible','unknown']),
  body('accessibility_features').optional().custom(value=>{const f=parseFeatures(value);return Array.isArray(f)&&f.length<=featureValues.length&&f.every(v=>featureValues.includes(v));}),...pointRules,valid,
  async(req,res,next)=>{const client=await pool.connect();try{await client.query('BEGIN');const {rows}=await client.query('SELECT created_by FROM places WHERE id=$1 FOR UPDATE',[req.params.id]);if(!rows[0]){await client.query('ROLLBACK');return res.status(404).json({error:'Об’єкт не знайдено.'});}if(rows[0].created_by!==req.session.user.id&&req.session.user.role!=='admin'){await client.query('ROLLBACK');return res.status(403).json({error:'Редагувати цей об’єкт може його автор або адміністратор.'});}
    const features=req.body.accessibility_features===undefined?undefined:JSON.stringify(parseFeatures(req.body.accessibility_features));
    await client.query(`UPDATE places SET name=$1,category=$2,description=$3,address=$4,latitude=$5,longitude=$6,accessibility=$7,accessibility_features=COALESCE($8::jsonb,accessibility_features),verification_status=CASE WHEN verification_status='confirmed' THEN 'needs_update' ELSE verification_status END WHERE id=$9`,[req.body.name,req.body.category,req.body.description||'',req.body.address||'',req.body.latitude,req.body.longitude,req.body.accessibility||'unknown',features,req.params.id]);
    await savePlacePhotos(client,req.params.id,req.session.user.id,req.files);await client.query('COMMIT');const item=await query(`${placeSelect} WHERE p.id=$1`,[req.params.id]);res.json({item:{...item.rows[0],photos:imageUrls(item.rows[0].photos)}});
  }catch(error){await client.query('ROLLBACK').catch(()=>{});await Promise.all((req.files||[]).map(f=>fs.unlink(f.path).catch(()=>{})));next(error);}finally{client.release();}});
router.delete('/places/:id([0-9a-fA-F-]{36})',requireAuth,async(req,res,next)=>{try{const {rows}=await query('SELECT p.created_by,ph.file_path FROM places p LEFT JOIN place_photos ph ON ph.place_id=p.id WHERE p.id=$1',[req.params.id]);if(!rows.length)return res.status(404).json({error:'Об’єкт не знайдено.'});if(rows[0].created_by!==req.session.user.id&&req.session.user.role!=='admin')return res.status(403).json({error:'Видалити цей об’єкт може його автор або адміністратор.'});await query('DELETE FROM places WHERE id=$1',[req.params.id]);await Promise.all(rows.filter(r=>r.file_path).map(r=>fs.unlink(path.join(uploadDir,path.basename(r.file_path))).catch(()=>{})));res.json({ok:true});}catch(error){next(error);}});
router.delete('/places/:id([0-9a-fA-F-]{36})/photos/:photoId([0-9a-fA-F-]{36})',requireAuth,async(req,res,next)=>{try{const {rows}=await query('SELECT ph.file_path,p.created_by FROM place_photos ph JOIN places p ON p.id=ph.place_id WHERE ph.id=$1 AND ph.place_id=$2',[req.params.photoId,req.params.id]);if(!rows[0])return res.status(404).json({error:'Фото не знайдено.'});if(rows[0].created_by!==req.session.user.id&&req.session.user.role!=='admin')return res.status(403).json({error:'Видалити це фото може автор об’єкта або адміністратор.'});await query('DELETE FROM place_photos WHERE id=$1',[req.params.photoId]);await fs.unlink(path.join(uploadDir,path.basename(rows[0].file_path))).catch(()=>{});res.json({ok:true});}catch(error){next(error);}});
router.post('/places/:id([0-9a-fA-F-]{36})/confirmations',requireAuth,async(req,res,next)=>{try{const {rows:places}=await query("SELECT id,created_by,verification_status FROM places WHERE id=$1 AND verification_status<>'rejected'",[req.params.id]);if(!places[0])return res.status(404).json({error:'Об’єкт не знайдено або його відхилено.'});if(places[0].created_by===req.session.user.id)return res.status(403).json({error:'Автор не може сам підтверджувати власний об’єкт.'});await query('INSERT INTO place_confirmations(place_id,user_id) VALUES($1,$2) ON CONFLICT(place_id,user_id) DO NOTHING',[req.params.id,req.session.user.id]);const {rows}=await query('SELECT count(*)::int AS confirmations FROM place_confirmations WHERE place_id=$1',[req.params.id]);res.json({ok:true,confirmations:rows[0].confirmations,verification_status:places[0].verification_status,message:'Підтвердження записано; статус перевірить модератор.'})}catch(error){next(error)}});
router.patch('/places/:id([0-9a-fA-F-]{36})/verification',requireAuth,requireAdmin,body('status').isIn(verifyValues).withMessage('Невідомий статус перевірки.'),valid,async(req,res,next)=>{try{const {rows}=await query('UPDATE places SET verification_status=$1,last_verified_at=CASE WHEN $1=\'confirmed\' THEN now() ELSE last_verified_at END WHERE id=$2 RETURNING id,verification_status,last_verified_at',[req.body.status,req.params.id]);if(!rows[0])return res.status(404).json({error:'Об’єкт не знайдено.'});res.json({item:rows[0]});}catch(error){next(error);}});
router.get('/places/:id([0-9a-fA-F-]{36})/issues',async(req,res,next)=>{try{const {rows}=await query(`SELECT r.id,r.title,r.description,r.status,r.created_at,u.display_name AS author FROM reports r JOIN users u ON u.id=r.created_by WHERE r.place_id=$1 ORDER BY r.created_at DESC LIMIT 50`,[req.params.id]);res.json({items:rows});}catch(error){next(error);}});
router.post('/places/:id([0-9a-fA-F-]{36})/issues',requireAuth,body('description').trim().isLength({min:10,max:2000}).withMessage('Опишіть проблему щонайменше 10 символами.'),body('category').isIn(reportCategories).withMessage('Оберіть тип проблеми.'),valid,async(req,res,next)=>{const client=await pool.connect();try{await client.query('BEGIN');const {rows:places}=await client.query('SELECT id,latitude,longitude,name FROM places WHERE id=$1',[req.params.id]);if(!places[0]){await client.query('ROLLBACK');return res.status(404).json({error:'Об’єкт не знайдено.'});}const {rows}=await client.query("INSERT INTO reports(created_by,title,description,category,latitude,longitude,place_id,status) VALUES($1,$2,$3,$4,$5,$6,$7,'new') RETURNING *",[req.session.user.id,('Проблема з об’єктом: '+places[0].name).slice(0,140),req.body.description,req.body.category,places[0].latitude,places[0].longitude,req.params.id]);const event=await client.query("INSERT INTO report_events(report_id,actor_id,event_type,status_to,comment,is_public) VALUES($1,$2,'created','new','Повідомлення про проблему на об’єкті.',true) RETURNING id",[rows[0].id,req.session.user.id]);await client.query("INSERT INTO notifications(user_id,report_id,event_id,notification_type,title,body) VALUES($1,$2,$3,'report_received','Звернення отримано','Повідомлення про проблему на об’єкті надіслано на перевірку.')",[req.session.user.id,rows[0].id,event.rows[0].id]);await client.query('COMMIT');res.status(201).json({item:rows[0]});}catch(error){await client.query('ROLLBACK').catch(()=>{});next(error);}finally{client.release();}});
router.get('/geocode',rateLimit({windowMs:15*60*1000,limit:60,standardHeaders:true,legacyHeaders:false}),async(req,res,next)=>{
  try {
    if(!process.env.OPENROUTESERVICE_API_KEY)return res.status(503).json({error:'Пошук адреси не налаштований: додайте OPENROUTESERVICE_API_KEY у .env.'});
    const text=typeof req.query.q==='string'?req.query.q.trim():'';
    if(text.length<3||text.length>120)return res.status(400).json({error:'Введіть адресу або місце (від 3 до 120 символів).'});
    const url=new URL('https://api.heigit.org/pelias/v1/search');url.searchParams.set('text',text);url.searchParams.set('size','5');url.searchParams.set('boundary.country','UKR');url.searchParams.set('focus.point.lat','50.2547');url.searchParams.set('focus.point.lon','28.6587');
    const response=await fetch(url,{headers:{Authorization:process.env.OPENROUTESERVICE_API_KEY,Accept:'application/json'},signal:AbortSignal.timeout(8000)});
    if(!response.ok){console.error('Geocoding provider returned HTTP',response.status);return res.status(response.status===429?429:502).json({error:'Сервіс пошуку адреси тимчасово не відповідає.'});}
    const data=await response.json();const results=(data.features||[]).map(feature=>({label:feature.properties?.label||feature.properties?.name||'Адреса',latitude:feature.geometry?.coordinates?.[1],longitude:feature.geometry?.coordinates?.[0]})).filter(item=>Number.isFinite(item.latitude)&&Number.isFinite(item.longitude));
    res.set('Cache-Control','private, max-age=300');res.json({items:results});
  }catch(error){if(error.name==='TimeoutError'||error.name==='AbortError')return res.status(504).json({error:'Пошук адреси перевищив час очікування.'});next(error);}
});

router.get('/admin/summary',requireAuth,requireAdmin,async(req,res,next)=>{
  const periods={ '30d':30, '90d':90, '12m':365, all:null };
  const period=Object.hasOwn(periods,req.query.period)?req.query.period:'12m';
  const since=periods[period]===null?null:new Date(Date.now()-periods[period]*86400000);
  const unit=period==='30d'||period==='90d'?'day':'month';
  try {
    const trendFor=table=>query(`WITH bounds AS (
        SELECT date_trunc($2,COALESCE($1::timestamptz,(SELECT min(created_at) FROM ${table}),now())) AS first_bucket,
               date_trunc($2,now()) AS last_bucket
      ), buckets AS (
        SELECT generate_series(first_bucket,last_bucket,CASE WHEN $2='day' THEN interval '1 day' ELSE interval '1 month' END) AS bucket FROM bounds
      ), totals AS (
        SELECT date_trunc($2,created_at) AS bucket,count(*)::int AS total FROM ${table}
        WHERE ($1::timestamptz IS NULL OR created_at >= $1) GROUP BY 1
      ) SELECT to_char(b.bucket,CASE WHEN $2='day' THEN 'DD Mon' ELSE 'Mon YY' END) AS label,
               COALESCE(t.total,0)::int AS value,b.bucket AS date
        FROM buckets b LEFT JOIN totals t USING(bucket) ORDER BY b.bucket`,[since,unit]);
    const [totals,roles,profiles,placeCategories,placeStatuses,reportCategories,reportStatuses,usersTrend,placesTrend,reportsTrend,activity,contributors,cities,osm,osmStatuses,lunKinds,lunStatuses,achievementStats,accessibilityFeatures,reportResolution,photoStats] = await Promise.all([
      query(`SELECT (SELECT count(*) FROM users)::int AS users,
        (SELECT count(*) FROM places)::int AS places,(SELECT count(*) FROM places WHERE verification_status='confirmed')::int AS confirmed_places,
        (SELECT count(*) FROM places WHERE verification_status IN ('new','review','needs_update'))::int AS places_needing_review,
        (SELECT count(*) FROM places WHERE last_verified_at IS NULL OR last_verified_at < now()-interval '180 days')::int AS stale_places,
        (SELECT count(*) FROM reports)::int AS reports,
        (SELECT count(*) FROM reports WHERE status IN ('new','review','needs_info'))::int AS open_reports,
        (SELECT count(*) FROM reports WHERE status='resolved')::int AS resolved_reports,
        (SELECT count(*) FROM community_events)::int AS events,
        (SELECT count(*) FROM community_comments WHERE status='active')::int AS comments,
        (SELECT count(*) FROM community_reactions)::int AS reactions,
        (SELECT count(*) FROM content_reports WHERE status='pending')::int AS pending_content_reports,
        (SELECT count(*) FROM notifications)::int AS notifications,
        (SELECT count(*) FROM notifications WHERE read_at IS NULL)::int AS unread_notifications,
        (SELECT count(*) FROM push_subscriptions)::int AS push_subscriptions,
        (SELECT COALESCE(sum(reputation_score),0)::int FROM user_profiles)::int AS reputation_points,
        (SELECT count(*) FROM user_achievements)::int AS achievements_awarded,
        (SELECT count(*) FROM place_confirmations)::int AS place_confirmations,
        (SELECT count(*) FROM lun_accessibility_records WHERE is_current)::int AS lun_records,
        (SELECT max(imported_at) FROM lun_accessibility_records WHERE is_current) AS lun_imported_at,
        (SELECT count(*) FROM osm_accessibility_places)::int AS osm_records,
        (SELECT max(last_seen_at) FROM osm_accessibility_places) AS osm_imported_at`),
      query(`SELECT role AS label,count(*)::int AS value FROM users GROUP BY role ORDER BY role`),
      query(`SELECT profile_visibility AS label,count(*)::int AS value FROM user_profiles GROUP BY profile_visibility ORDER BY profile_visibility`),
      query(`SELECT category AS label,count(*)::int AS value FROM places WHERE ($1::timestamptz IS NULL OR created_at >= $1) GROUP BY category ORDER BY value DESC,category`,[since]),
      query(`SELECT verification_status AS label,count(*)::int AS value FROM places WHERE ($1::timestamptz IS NULL OR created_at >= $1) GROUP BY verification_status ORDER BY value DESC,verification_status`,[since]),
      query(`SELECT category AS label,count(*)::int AS value FROM reports WHERE ($1::timestamptz IS NULL OR created_at >= $1) GROUP BY category ORDER BY value DESC,category`,[since]),
      query(`SELECT status AS label,count(*)::int AS value FROM reports WHERE ($1::timestamptz IS NULL OR created_at >= $1) GROUP BY status ORDER BY value DESC,status`,[since]),
      trendFor('users'),trendFor('places'),trendFor('reports'),
      query(`SELECT event_type AS label,count(*)::int AS value FROM community_events WHERE ($1::timestamptz IS NULL OR created_at >= $1) GROUP BY event_type ORDER BY value DESC,event_type`,[since]),
      query(`SELECT u.display_name,p.username,p.city,p.reputation_score,
        (SELECT count(*)::int FROM places x WHERE x.created_by=u.id) AS places,
        (SELECT count(*)::int FROM reports x WHERE x.created_by=u.id) AS reports,
        (SELECT count(*)::int FROM reputation_transactions x WHERE x.user_id=u.id) AS reputation_actions
        FROM users u JOIN user_profiles p ON p.user_id=u.id
        WHERE EXISTS(SELECT 1 FROM places x WHERE x.created_by=u.id) OR EXISTS(SELECT 1 FROM reports x WHERE x.created_by=u.id)
        ORDER BY (SELECT count(*) FROM places x WHERE x.created_by=u.id)+(SELECT count(*) FROM reports x WHERE x.created_by=u.id) DESC,p.reputation_score DESC LIMIT 10`),
      query(`SELECT COALESCE(NULLIF(btrim(city),''),'Не вказано') AS label,count(*)::int AS value FROM user_profiles GROUP BY 1 ORDER BY value DESC,label LIMIT 12`),
      query(`SELECT count(*)::int AS count,count(*) FILTER(WHERE wheelchair_status='yes')::int AS yes,
        count(*) FILTER(WHERE wheelchair_status='limited')::int AS limited,count(*) FILTER(WHERE wheelchair_status='no')::int AS no FROM osm_accessibility_places`),
      query(`SELECT wheelchair_status AS label,count(*)::int AS value FROM osm_accessibility_places GROUP BY wheelchair_status ORDER BY value DESC`),
      query(`SELECT kind AS label,count(*)::int AS value FROM lun_accessibility_records WHERE is_current GROUP BY kind ORDER BY value DESC,kind LIMIT 12`),
      query(`SELECT COALESCE(NULLIF(rating_authority,''),'Не зазначено') AS label,count(*)::int AS value FROM lun_accessibility_records WHERE is_current GROUP BY 1 ORDER BY value DESC LIMIT 8`),
      query(`SELECT a.name AS label,count(*)::int AS value FROM user_achievements ua JOIN achievements a ON a.id=ua.achievement_id GROUP BY a.name ORDER BY value DESC,a.name`),
      query(`SELECT f.feature AS label,count(*)::int AS value FROM places p CROSS JOIN LATERAL jsonb_array_elements_text(p.accessibility_features) AS f(feature) WHERE ($1::timestamptz IS NULL OR p.created_at >= $1) GROUP BY f.feature ORDER BY value DESC,f.feature`,[since]),
      query(`SELECT count(*) FILTER(WHERE r.status='resolved' AND e.created_at IS NOT NULL)::int AS resolved_with_time,
        round(avg(EXTRACT(epoch FROM e.created_at-r.created_at)/86400.0) FILTER(WHERE r.status='resolved'),1) AS avg_days_to_resolve,
        count(*) FILTER(WHERE r.status IN ('new','review','needs_info') AND r.created_at<now()-interval '7 days')::int AS open_over_7_days,
        count(*) FILTER(WHERE r.status IN ('new','review','needs_info') AND r.created_at<now()-interval '30 days')::int AS open_over_30_days
        FROM reports r LEFT JOIN LATERAL(SELECT min(created_at) AS created_at FROM report_events WHERE report_id=r.id AND status_to='resolved') e ON true`),
      query(`SELECT (SELECT count(*)::int FROM place_photos) AS place_photos,(SELECT count(*)::int FROM report_photos) AS report_photos`)
    ]);
    res.set('Cache-Control','private, no-store');
    res.json({period,since,totals:totals.rows[0],roles:roles.rows,profiles:profiles.rows,placeCategories:placeCategories.rows,placeStatuses:placeStatuses.rows,
      reportCategories:reportCategories.rows,reportStatuses:reportStatuses.rows,trends:{users:usersTrend.rows,places:placesTrend.rows,reports:reportsTrend.rows},
      activity:activity.rows,contributors:contributors.rows,cities:cities.rows,osm:osm.rows[0],osmStatuses:osmStatuses.rows,
      lunKinds:lunKinds.rows,lunStatuses:lunStatuses.rows,achievementStats:achievementStats.rows,accessibilityFeatures:accessibilityFeatures.rows,reportResolution:reportResolution.rows[0],photos:photoStats.rows[0],generatedAt:new Date().toISOString(),
      notes:{source:'Поточні записи PostgreSQL; зовнішні джерела показано окремо.',routes:'Побудовані маршрути не зберігаються, тому їх використання не підраховується.',activity:'Перегляди сторінок та кліки не збираються.'}});
  } catch(error) { next(error); }
});
module.exports=router;
