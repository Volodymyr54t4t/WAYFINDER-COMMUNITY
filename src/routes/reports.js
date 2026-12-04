const express = require('express');
const rateLimit = require('express-rate-limit');
const { body, validationResult } = require('express-validator');
const { pool, query } = require('../lib/db');
const { requireAuth, requireModerator } = require('../middleware/auth');
const { imageUpload, verifyImages, filesOf, removeUploadedFiles } = require('../lib/image-upload');
const { canTransition, labels, noticeTypes } = require('../lib/report-workflow');
const { sendUserPush } = require('../lib/web-push');
const router = express.Router();

const reportCategories = [
  'ramp_blocked','elevator_broken','sidewalk_blocked','missing_accessible_entry',
  'tactile_paving_damaged','crossing_blocked','accessibility_outdated','object_inaccurate',
  'sidewalk','crossing','construction','transport','other'
];
const reportStatuses = Object.keys(labels);
const baseSelect = `SELECT r.id,r.created_by,r.place_id,r.title,r.description,r.category,r.address,
  r.latitude,r.longitude,r.status,r.photo_path,r.created_at,u.display_name AS author,
  p.name AS place_name,
  COALESCE((SELECT json_agg(json_build_object('id',ph.id,'url',ph.file_path,'created_at',ph.created_at) ORDER BY ph.created_at)
    FROM report_photos ph WHERE ph.report_id=r.id),'[]'::json) AS photos,
  COALESCE((SELECT max(e.created_at) FROM report_events e WHERE e.report_id=r.id),r.created_at) AS updated_at
  FROM reports r JOIN users u ON u.id=r.created_by LEFT JOIN places p ON p.id=r.place_id`;
function reportFiles(req) { return filesOf(req); }
function photosFor(report) {
  const photos = report.photos || [];
  if (report.photo_path && !photos.some(photo => photo.url === report.photo_path)) {
    photos.unshift({ id: null, url: report.photo_path, created_at: report.created_at });
  }
  return photos;
}
function bboxParts(value) {
  if (!value) return null;
  const p=String(value).split(',').map(Number);
  if(p.length!==4||p.some(n=>!Number.isFinite(n))||p[0]<-180||p[0]>180||p[2]<-180||p[2]>180||p[1]<-90||p[1]>90||p[3]<-90||p[3]>90||p[1]>=p[3])return false;
  return p;
}
async function validateInput(req,res,next){
  const errors=validationResult(req);
  if(!errors.isEmpty()){await removeUploadedFiles(req);return res.status(400).json({error:errors.array()[0].msg});}
  next();
}
function addNotification(client,userId,reportId,eventId,type,title,body){
  return client.query(`INSERT INTO notifications(user_id,report_id,event_id,notification_type,title,body)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,event_id) DO NOTHING`,[userId,reportId,eventId,type,title,body]);
}
async function storePhotos(client,reportId,userId,files){
  for(const file of files){
    await client.query('INSERT INTO report_photos(report_id,uploaded_by,file_path) VALUES($1,$2,$3)',[reportId,userId,'/uploads/'+require('node:path').basename(file.filename)]);
  }
}
async function readReport(id){
  const {rows}=await query(`${baseSelect} WHERE r.id=$1`,[id]);
  if(!rows[0])return null;
  const report=rows[0];report.photos=photosFor(report);return report;
}
function reportLimiter(){return rateLimit({windowMs:60*60*1000,limit:6,standardHeaders:true,legacyHeaders:false,message:{error:'Досягнуто ліміт звернень. Спробуйте пізніше.'}})}

router.get('/',async(req,res,next)=>{
  try{
    const where=[],params=[];const bbox=bboxParts(req.query.bbox);
    if(bbox===false)return res.status(400).json({error:'Координати області карти некоректні.'});
    if(bbox){const [west,south,east,north]=bbox;params.push(west,south,east,north);where.push(`${west<=east?'(r.longitude >= $1 AND r.longitude <= $3)':'(r.longitude >= $1 OR r.longitude <= $3)'} AND r.latitude >= $2 AND r.latitude <= $4`);}
    if(req.query.category){const cats=String(req.query.category).split(',');if(cats.some(x=>!reportCategories.includes(x)))return res.status(400).json({error:'Невідома категорія звернення.'});params.push(cats);where.push(`r.category=ANY($${params.length}::text[])`);}
    if(req.query.status){const statuses=String(req.query.status).split(',');if(statuses.some(x=>!reportStatuses.includes(x)))return res.status(400).json({error:'Невідомий статус звернення.'});params.push(statuses);where.push(`r.status=ANY($${params.length}::text[])`);}
    if(req.query.from){if(!/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from)))return res.status(400).json({error:'Перевірте початкову дату.'});params.push(req.query.from);where.push(`r.created_at >= $${params.length}::date`);}
    if(req.query.to){if(!/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to)))return res.status(400).json({error:'Перевірте кінцеву дату.'});params.push(req.query.to);where.push(`r.created_at < ($${params.length}::date + interval '1 day')`);}
    if(req.query.search){const text=String(req.query.search).trim().slice(0,120);params.push('%'+text.replace(/[\\%_]/g,'\\$&')+'%');where.push(`(r.title ILIKE $${params.length} ESCAPE E'\\\\' OR r.description ILIKE $${params.length} ESCAPE E'\\\\' OR r.address ILIKE $${params.length} ESCAPE E'\\\\')`);}
    const sort=String(req.query.sort||'newest');
    const order=sort==='oldest'?'r.created_at ASC':sort==='relevance'?`CASE r.status WHEN 'new' THEN 0 WHEN 'review' THEN 1 WHEN 'needs_info' THEN 2 WHEN 'confirmed' THEN 3 WHEN 'handed_off' THEN 4 WHEN 'resolved' THEN 5 ELSE 6 END,updated_at DESC`:'r.created_at DESC';
    const limit=Math.max(1,Math.min(100,Number.parseInt(req.query.limit,10)||50));const offset=Math.max(0,Number.parseInt(req.query.offset,10)||0);params.push(limit,offset);
    const {rows}=await query(`${baseSelect}${where.length?' WHERE '+where.join(' AND '):''} ORDER BY ${order} LIMIT $${params.length-1} OFFSET $${params.length}`,params);
    res.json({items:rows.map(report=>({...report,photos:photosFor(report)})),count:rows.length});
  }catch(error){next(error);}
});
router.get('/mine',requireAuth,async(req,res,next)=>{
  try{const {rows}=await query(`${baseSelect} WHERE r.created_by=$1 ORDER BY r.created_at DESC LIMIT 100`,[req.session.user.id]);res.json({items:rows.map(report=>({...report,photos:photosFor(report)}))});}catch(error){next(error);}
});
router.post('/',reportLimiter(),requireAuth,imageUpload.fields([{name:'photos',maxCount:5},{name:'photo',maxCount:1}]),verifyImages,
  body('category').isIn(reportCategories).withMessage('Оберіть категорію звернення.'),
  body('title').trim().isLength({min:4,max:140}).withMessage('Назва має містити від 4 до 140 символів.'),
  body('description').trim().isLength({min:10,max:2000}).withMessage('Опишіть проблему щонайменше 10 символами.'),
  body('address').optional().trim().isLength({max:240}).withMessage('Адреса має містити не більше 240 символів.'),
  body('place_id').optional({checkFalsy:true}).isUUID().withMessage('Пов’язаний об’єкт має некоректний ідентифікатор.'),
  body('idempotency_key').isUUID().withMessage('Оновіть форму перед надсиланням.'),
  ...[
    body('latitude').isFloat({min:-90,max:90}).withMessage('Перевірте широту.'),
    body('longitude').isFloat({min:-180,max:180}).withMessage('Перевірте довготу.')
  ],validateInput,async(req,res,next)=>{
    const client=await pool.connect();const files=reportFiles(req);let committed=false;
    try{
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)',[req.session.user.id]);
      const existing=await client.query('SELECT id FROM reports WHERE created_by=$1 AND submission_key=$2',[req.session.user.id,req.body.idempotency_key]);
      if(existing.rows[0]){await client.query('ROLLBACK');await removeUploadedFiles(req);const report=await readReport(existing.rows[0].id);return res.status(200).json({item:report,duplicate:true});}
      const duplicate=await client.query(`SELECT id FROM reports WHERE created_by=$1 AND lower(btrim(title))=lower(btrim($2)) AND category=$3
        AND round(latitude::numeric,4)=round($4::numeric,4) AND round(longitude::numeric,4)=round($5::numeric,4)
        AND created_at>now()-interval '15 minutes' AND status<>'rejected' LIMIT 1`,[req.session.user.id,req.body.title,req.body.category,req.body.latitude,req.body.longitude]);
      if(duplicate.rows[0]){await client.query('ROLLBACK');await removeUploadedFiles(req);return res.status(409).json({error:'Схоже звернення вже створене нещодавно.',reportId:duplicate.rows[0].id});}
      if(req.body.place_id){const place=await client.query('SELECT id FROM places WHERE id=$1',[req.body.place_id]);if(!place.rows[0]){await client.query('ROLLBACK');await removeUploadedFiles(req);return res.status(400).json({error:'Пов’язаний об’єкт не знайдено.'});}}
      const legacyPhoto=files[0]?'/uploads/'+require('node:path').basename(files[0].filename):null;
      const {rows}=await client.query(`INSERT INTO reports(created_by,place_id,title,description,category,address,latitude,longitude,status,photo_path,submission_key)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'new',$9,$10) RETURNING id`,[req.session.user.id,req.body.place_id||null,req.body.title,req.body.description,req.body.category,req.body.address||'',req.body.latitude,req.body.longitude,legacyPhoto,req.body.idempotency_key]);
      const reportId=rows[0].id;
      await storePhotos(client,reportId,req.session.user.id,files);
      const event=await client.query(`INSERT INTO report_events(report_id,actor_id,event_type,status_from,status_to,comment,is_public)
        VALUES($1,$2,'created',NULL,'new','Звернення надіслано на перевірку.',true) RETURNING id`,[reportId,req.session.user.id]);
      await addNotification(client,req.session.user.id,reportId,event.rows[0].id,'report_received','Звернення отримано','Звернення отримало статус «Нове» і очікує на перевірку.');
      await client.query('COMMIT');committed=true;
      const report=await readReport(reportId);res.status(201).json({item:report});sendUserPush(req.session.user.id,'Звернення отримано','Звернення очікує на перевірку.','/reports/'+reportId).catch(error=>console.error('Push notification failed:',error.message));
    }catch(error){if(!committed)await client.query('ROLLBACK').catch(()=>{});await removeUploadedFiles(req);next(error);}
    finally{client.release();}
  });
router.get('/:id([0-9a-fA-F-]{36})',async(req,res,next)=>{
  try{const report=await readReport(req.params.id);if(!report)return res.status(404).json({error:'Звернення не знайдено.'});const isModerator=['moderator','admin'].includes(req.session.user?.role),isAuthor=req.session.user?.id===report.created_by;const {rows}=await query(`SELECT e.id,e.event_type,e.status_from,e.status_to,e.comment,e.is_public,e.created_at,u.display_name AS actor
    FROM report_events e LEFT JOIN users u ON u.id=e.actor_id WHERE e.report_id=$1 AND ($2::boolean OR e.is_public=true) ORDER BY e.created_at`,[report.id,isModerator]);report.history=rows;report.canReply=Boolean(isAuthor&&report.status==='needs_info');report.canModerate=isModerator;res.json({item:report});}catch(error){next(error);}
});
router.get('/:id([0-9a-fA-F-]{36})/history',requireModerator,async(req,res,next)=>{try{const {rows}=await query(`SELECT e.id,e.event_type,e.status_from,e.status_to,e.comment,e.is_public,e.created_at,u.display_name AS actor FROM report_events e LEFT JOIN users u ON u.id=e.actor_id WHERE e.report_id=$1 ORDER BY e.created_at`,[req.params.id]);res.json({items:rows});}catch(error){next(error);}});
router.patch('/:id([0-9a-fA-F-]{36})/status',requireModerator,body('status').isIn(reportStatuses).withMessage('Оберіть статус.'),body('comment').optional().trim().isLength({max:2000}).withMessage('Коментар має бути до 2000 символів.'),validateInput,async(req,res,next)=>{
  const client=await pool.connect();try{await client.query('BEGIN');const {rows}=await client.query('SELECT id,created_by,status FROM reports WHERE id=$1 FOR UPDATE',[req.params.id]);if(!rows[0]){await client.query('ROLLBACK');return res.status(404).json({error:'Звернення не знайдено.'});}const old=rows[0].status,nextStatus=req.body.status,comment=(req.body.comment||'').trim();if(!canTransition(old,nextStatus)){await client.query('ROLLBACK');return res.status(409).json({error:'Такий перехід статусу недозволений.'});}if(['needs_info','rejected','resolved','handed_off'].includes(nextStatus)&&comment.length<8){await client.query('ROLLBACK');return res.status(400).json({error:'Додайте пояснення щонайменше з 8 символів.'});}
    await client.query('UPDATE reports SET status=$1 WHERE id=$2',[nextStatus,req.params.id]);const event=await client.query(`INSERT INTO report_events(report_id,actor_id,event_type,status_from,status_to,comment,is_public) VALUES($1,$2,'status_changed',$3,$4,$5,true) RETURNING id`,[req.params.id,req.session.user.id,old,nextStatus,comment]);const title='Статус звернення змінено: '+labels[nextStatus];const bodyText=comment||'Статус вашого звернення оновлено.';await addNotification(client,rows[0].created_by,req.params.id,event.rows[0].id,noticeTypes[nextStatus]||'in_review',title,bodyText);await client.query('COMMIT');const report=await readReport(req.params.id);res.json({item:report});sendUserPush(rows[0].created_by,title,bodyText,'/reports/'+req.params.id).catch(error=>console.error('Push notification failed:',error.message));
  }catch(error){await client.query('ROLLBACK').catch(()=>{});next(error);}finally{client.release();}
});
router.post('/:id([0-9a-fA-F-]{36})/moderation-notes',requireModerator,body('comment').trim().isLength({min:2,max:2000}).withMessage('Коментар має містити від 2 до 2000 символів.'),validateInput,async(req,res,next)=>{
  try{const {rows}=await query('SELECT status FROM reports WHERE id=$1',[req.params.id]);if(!rows[0])return res.status(404).json({error:'Звернення не знайдено.'});const {rows:event}=await query(`INSERT INTO report_events(report_id,actor_id,event_type,status_from,status_to,comment,is_public) VALUES($1,$2,'moderation_note',$3,$3,$4,false) RETURNING id,created_at`,[req.params.id,req.session.user.id,rows[0].status,req.body.comment.trim()]);res.status(201).json({item:event[0]});}catch(error){next(error);}
});
router.post('/:id([0-9a-fA-F-]{36})/replies',requireAuth,body('comment').trim().isLength({min:2,max:2000}).withMessage('Додаткова інформація має містити від 2 до 2000 символів.'),validateInput,async(req,res,next)=>{
  const client=await pool.connect();try{await client.query('BEGIN');const {rows}=await client.query('SELECT created_by,status FROM reports WHERE id=$1 FOR UPDATE',[req.params.id]);if(!rows[0]){await client.query('ROLLBACK');return res.status(404).json({error:'Звернення не знайдено.'});}if(rows[0].created_by!==req.session.user.id){await client.query('ROLLBACK');return res.status(403).json({error:'Відповісти може лише автор звернення.'});}if(rows[0].status!=='needs_info'){await client.query('ROLLBACK');return res.status(409).json({error:'Відповідь доступна, коли звернення потребує уточнення.'});}const event=await client.query(`INSERT INTO report_events(report_id,actor_id,event_type,status_from,status_to,comment,is_public) VALUES($1,$2,'reporter_reply','needs_info','needs_info',$3,true) RETURNING id`,[req.params.id,req.session.user.id,req.body.comment.trim()]);await client.query(`INSERT INTO notifications(user_id,report_id,event_id,notification_type,title,body) SELECT id,$1,$2,'moderator_reply','Надійшло уточнення до звернення',$3 FROM users WHERE role IN ('moderator','admin') ON CONFLICT(user_id,event_id) DO NOTHING`,[req.params.id,event.rows[0].id,req.body.comment.trim().slice(0,1000)]);await client.query('COMMIT');res.status(201).json({ok:true});}catch(error){await client.query('ROLLBACK').catch(()=>{});next(error);}finally{client.release();}
});
module.exports=router;
