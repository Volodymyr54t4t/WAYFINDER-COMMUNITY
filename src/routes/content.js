const express = require('express');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { body, validationResult } = require('express-validator');
const { pool, query } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();
const uploadDir = path.join(__dirname, '../../uploads');
const categoryValues = ['ramp','elevator','accessible_entry','lowered_curb','tactile_paving','accessible_toilet','crossing','obstacle','entrance','transport','health','culture','other'];
const verifyValues = ['new','review','confirmed','needs_update','rejected'];
const featureValues = ['step_free_entry','wide_entry','tactile_navigation','accessible_toilet','elevator','accessible_parking'];
const reportCategories = ['sidewalk','crossing','construction','transport','other'];
const valid = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    if (req.files) Promise.all(req.files.map(f => fs.unlink(f.path).catch(() => {})));
    if (req.file) fs.unlink(req.file.path).catch(() => {});
    return res.status(400).json({ error: errors.array()[0].msg });
  }
  next();
};
const pointRules = [
  body('latitude').isFloat({ min: -90, max: 90 }).withMessage('Перевірте широту.'),
  body('longitude').isFloat({ min: -180, max: 180 }).withMessage('Перевірте довготу.')
];
const storage = multer.diskStorage({
  destination: uploadDir,
  filename: (req, file, cb) => cb(null, crypto.randomUUID() + ({'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp'}[file.mimetype] || '.bin'))
});
const imageUpload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 5 },
  fileFilter: (req, file, cb) => ['image/jpeg','image/png','image/webp'].includes(file.mimetype) ? cb(null, true) : cb(new Error('Дозволені формати фото: JPEG, PNG або WebP.'))
});
async function verifyImages(req, res, next) {
  const files = req.files || (req.file ? [req.file] : []);
  try {
    for (const file of files) {
      const handle = await fs.open(file.path, 'r');
      const bytes = Buffer.alloc(12);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      await handle.close();
      const b = bytes.subarray(0, bytesRead);
      const matches = file.mimetype === 'image/jpeg' ? b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
        : file.mimetype === 'image/png' ? b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
          : b.subarray(0,4).toString() === 'RIFF' && b.subarray(8,12).toString() === 'WEBP';
      if (!matches) throw new Error('Фото не відповідає формату JPEG, PNG або WebP.');
    }
    next();
  } catch (error) {
    await Promise.all(files.map(f => fs.unlink(f.path).catch(() => {})));
    res.status(400).json({ error: error.message || 'Не вдалося перевірити фото.' });
  }
}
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
  body('accessibility_features').custom(value => { const f=parseFeatures(value); return Array.isArray(f)&&f.length<=featureValues.length&&f.every(v=>featureValues.includes(v)); }).withMessage('Перевірте характеристики доступності.'),
  ...pointRules, valid, async (req,res,next) => {
    const client=await pool.connect();
    try {
      const features=parseFeatures(req.body.accessibility_features);
      await client.query('BEGIN');
      const {rows}=await client.query(`INSERT INTO places(created_by,name,category,description,address,latitude,longitude,accessibility,verification_status,accessibility_features)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'new',$9::jsonb) RETURNING id`,[req.session.user.id,req.body.name,req.body.category,req.body.description||'',req.body.address||'',req.body.latitude,req.body.longitude,req.body.accessibility||'unknown',JSON.stringify(features)]);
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
router.post('/places/:id([0-9a-fA-F-]{36})/confirmations',requireAuth,async(req,res,next)=>{try{const client=await pool.connect();try{await client.query('BEGIN');const {rows}=await client.query("SELECT id FROM places WHERE id=$1 AND verification_status<>'rejected' FOR UPDATE",[req.params.id]);if(!rows[0]){await client.query('ROLLBACK');return res.status(404).json({error:'Об’єкт не знайдено або його відхилено.'});}await client.query('INSERT INTO place_confirmations(place_id,user_id) VALUES($1,$2) ON CONFLICT(place_id,user_id) DO UPDATE SET confirmed_at=now()',[req.params.id,req.session.user.id]);await client.query("UPDATE places SET last_verified_at=now(),verification_status='confirmed' WHERE id=$1",[req.params.id]);await client.query('COMMIT');res.json({ok:true,verification_status:'confirmed'});}catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}}catch(error){next(error);}});
router.patch('/places/:id([0-9a-fA-F-]{36})/verification',requireAuth,requireAdmin,body('status').isIn(verifyValues).withMessage('Невідомий статус перевірки.'),valid,async(req,res,next)=>{try{const {rows}=await query('UPDATE places SET verification_status=$1,last_verified_at=CASE WHEN $1=\'confirmed\' THEN now() ELSE last_verified_at END WHERE id=$2 RETURNING id,verification_status,last_verified_at',[req.body.status,req.params.id]);if(!rows[0])return res.status(404).json({error:'Об’єкт не знайдено.'});res.json({item:rows[0]});}catch(error){next(error);}});
router.get('/places/:id([0-9a-fA-F-]{36})/issues',async(req,res,next)=>{try{const {rows}=await query(`SELECT r.id,r.title,r.description,r.status,r.created_at,u.display_name AS author FROM reports r JOIN users u ON u.id=r.created_by WHERE r.place_id=$1 ORDER BY r.created_at DESC LIMIT 50`,[req.params.id]);res.json({items:rows});}catch(error){next(error);}});
router.post('/places/:id([0-9a-fA-F-]{36})/issues',requireAuth,body('description').trim().isLength({min:10,max:2000}).withMessage('Опишіть проблему щонайменше 10 символами.'),body('category').isIn(reportCategories).withMessage('Оберіть тип проблеми.'),valid,async(req,res,next)=>{try{const {rows:places}=await query('SELECT id,latitude,longitude,name FROM places WHERE id=$1',[req.params.id]);if(!places[0])return res.status(404).json({error:'Об’єкт не знайдено.'});const {rows}=await query('INSERT INTO reports(created_by,title,description,category,latitude,longitude,place_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[req.session.user.id,('Проблема з об’єктом: '+places[0].name).slice(0,140),req.body.description,req.body.category,places[0].latitude,places[0].longitude,req.params.id]);res.status(201).json({item:rows[0]});}catch(error){next(error);}});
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

router.get('/reports',async(req,res,next)=>{try{const {rows}=await query('SELECT r.id,r.place_id,r.title,r.description,r.category,r.latitude,r.longitude,r.status,r.photo_path,r.created_at,u.display_name AS author FROM reports r JOIN users u ON u.id=r.created_by ORDER BY r.created_at DESC LIMIT 200');res.json({items:rows});}catch(error){next(error);}});
router.post('/reports',requireAuth,imageUpload.single('photo'),verifyImages,body('title').trim().isLength({min:4,max:140}).withMessage('Заголовок має містити від 4 до 140 символів.'),body('description').trim().isLength({min:10,max:2000}).withMessage('Опишіть перешкоду щонайменше 10 символами.'),body('category').isIn(reportCategories),...pointRules,valid,async(req,res,next)=>{try{const photo=req.file?'/uploads/'+path.basename(req.file.filename):null;const {rows}=await query('INSERT INTO reports(created_by,title,description,category,latitude,longitude,photo_path) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[req.session.user.id,req.body.title,req.body.description,req.body.category,req.body.latitude,req.body.longitude,photo]);res.status(201).json({item:rows[0]});}catch(error){if(req.file)await fs.unlink(req.file.path).catch(()=>{});next(error);}});
router.patch('/reports/:id/status',requireAuth,requireAdmin,body('status').isIn(['open','reviewing','resolved']),valid,async(req,res,next)=>{try{const {rows}=await query('UPDATE reports SET status=$1 WHERE id=$2 RETURNING *',[req.body.status,req.params.id]);if(!rows[0])return res.status(404).json({error:'Повідомлення не знайдено.'});res.json({item:rows[0]});}catch(error){next(error);}});
router.get('/admin/summary',requireAuth,requireAdmin,async(req,res,next)=>{try{const {rows}=await query("SELECT (SELECT count(*) FROM users)::int AS members,(SELECT count(*) FROM places)::int AS places,(SELECT count(*) FROM reports WHERE status='open')::int AS open_reports");res.json(rows[0]);}catch(error){next(error);}});
module.exports=router;
