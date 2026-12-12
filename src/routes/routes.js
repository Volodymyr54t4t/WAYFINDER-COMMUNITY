const express = require('express');
const rateLimit = require('express-rate-limit');
const { body, validationResult } = require('express-validator');
const { pool, query } = require('../lib/db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
const routeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 18, standardHeaders: true, legacyHeaders: false, message: { error: 'Забагато запитів на маршрути. Спробуйте трохи пізніше.' } });
const feedbackLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 6, standardHeaders: true, legacyHeaders: false, message: { error: 'Досягнуто ліміт повідомлень. Спробуйте пізніше.' } });
const placeCategories = new Set(['ramp','elevator','accessible_entry','lowered_curb','tactile_paving','accessible_toilet','crossing','obstacle','entrance','transport','health','culture','other']);
const reportCategories = new Set(['sidewalk','crossing','construction','transport','other','ramp_blocked','elevator_broken','sidewalk_blocked','missing_accessible_entry','tactile_paving_damaged','crossing_blocked','accessibility_outdated','object_inaccurate']);
const placeLabels = {ramp:'Пандус',elevator:'Ліфт',accessible_entry:'Доступний вхід',lowered_curb:'Понижений бордюр',tactile_paving:'Тактильна плитка',accessible_toilet:'Доступна вбиральня',crossing:'Пішохідний перехід',obstacle:'Перешкода',entrance:'Вхід',transport:'Транспорт',health:'Медицина',culture:'Культура',other:'Інше'};
const reportLabels = {sidewalk:'Тротуар',crossing:'Перехід',construction:'Будівельні роботи',transport:'Транспорт',other:'Інше',ramp_blocked:'Заблокований пандус',elevator_broken:'Несправний ліфт',sidewalk_blocked:'Заблокований тротуар',missing_accessible_entry:'Відсутній доступний вхід',tactile_paving_damaged:'Пошкоджена тактильна плитка',crossing_blocked:'Проблемний перехід',accessibility_outdated:'Дані потребують оновлення',object_inaccurate:'Неточні дані про об’єкт'};

function validate(req, res, next) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
  next();
}

// Equirectangular distance is accurate enough for ranking nearby map observations in a city.
function segmentDistanceMeters(point, a, b) {
  const lat0 = point[1] * Math.PI / 180;
  const scaleX = 111320 * Math.cos(lat0), scaleY = 110574;
  const px = (point[0] - a[0]) * scaleX, py = (point[1] - a[1]) * scaleY;
  const bx = (b[0] - a[0]) * scaleX, by = (b[1] - a[1]) * scaleY;
  const t = Math.max(0, Math.min(1, (px * bx + py * by) / (bx * bx + by * by || 1)));
  return Math.hypot(px - t * bx, py - t * by);
}
function distanceToRoute(point, line) {
  let minimum = Infinity;
  for (let i = 1; i < line.length; i++) minimum = Math.min(minimum, segmentDistanceMeters(point, line[i - 1], line[i]));
  return minimum;
}
function routeBbox(line) {
  const lats = line.map(x => x[1]), lons = line.map(x => x[0]);
  const padLat = 0.0025;
  const avgLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const padLon = Math.min(0.02, padLat / Math.max(0.2, Math.cos(avgLat * Math.PI / 180)));
  return { west: Math.min(...lons) - padLon, east: Math.max(...lons) + padLon, south: Math.max(-90, Math.min(...lats) - padLat), north: Math.min(90, Math.max(...lats) + padLat) };
}
function positionAlongRoute(point,line) {
  let best=Infinity,position=0,offset=0;
  for(let i=1;i<line.length;i++){
    const a=line[i-1],b=line[i],lat0=point[1]*Math.PI/180,sx=111320*Math.cos(lat0),sy=110574;
    const dx=(b[0]-a[0])*sx,dy=(b[1]-a[1])*sy,length=Math.hypot(dx,dy);
    const px=(point[0]-a[0])*sx,py=(point[1]-a[1])*sy,t=Math.max(0,Math.min(1,(px*dx+py*dy)/(dx*dx+dy*dy||1)));
    const d=Math.hypot(px-t*dx,py-t*dy);if(d<best){best=d;position=offset+t*length}offset+=length;
  }
  return { distance:best, position, total:offset };
}
function confidence(infrastructure, barrierCount, distanceKm) {
  const binSize=500,binsTotal=Math.max(1,Math.ceil(distanceKm*1000/binSize));
  const observedBins=new Set(infrastructure.map(p=>Math.floor(p.route_position_m/binSize)));
  const coverage=observedBins.size/binsTotal;
  if (infrastructure.length >= 2 && barrierCount === 0 && coverage >= 0.7) return { level: 'high', label: 'Висока повнота даних', note: `Нещодавно перевірені об’єкти відмічені на ${Math.round(coverage*100)}% умовних відрізків по 500 м. Це не є гарантією доступності.` };
  if (infrastructure.length > 0 || barrierCount > 0) return { level: 'partial', label: 'Часткова інформація', note: 'Є окремі перевірені об’єкти або повідомлення, але дані покривають маршрут не повністю.' };
  return { level: 'low', label: 'Недостатньо перевірених даних', note: `У базі немає актуальних спостережень уздовж маршруту${distanceKm > 0 ? ` довжиною ${distanceKm.toFixed(1)} км` : ''}. Відсутність позначок не означає відсутність перешкод.` };
}

const maneuverLabels = {
  0:'Поверніть ліворуч',1:'Поверніть праворуч',2:'Різко поверніть ліворуч',3:'Різко поверніть праворуч',
  4:'Трохи лівіше',5:'Трохи правіше',6:'Продовжуйте прямо',7:'В’їдьте на кільце',
  8:'З’їдьте з кільця',9:'Розверніться',10:'Ви прибули до пункту призначення',
  11:'Почніть рух',12:'Тримайтеся ліворуч',13:'Тримайтеся праворуч'
};

function routeSteps(feature) {
  const line = feature.geometry?.coordinates || [];
  return (feature.properties?.segments || []).flatMap(segment => segment.steps || []).map((step, index) => {
    const startIndex = Number(step.way_points?.[0]);
    const point = Number.isInteger(startIndex) ? line[startIndex] : null;
    const base = maneuverLabels[step.type] || step.instruction || 'Продовжуйте маршрутом';
    const street = typeof step.name === 'string' && step.name.trim() && step.name !== '-' ? ` на ${step.name.trim().slice(0,120)}` : '';
    return {
      number:index+1,
      instruction:/^(Ви прибули|Почніть)/.test(base) ? base : `${base}${street}`,
      distance_m:Number.isFinite(Number(step.distance)) ? Number(step.distance) : 0,
      duration_s:Number.isFinite(Number(step.duration)) ? Number(step.duration) : 0,
      point_index:Number.isInteger(startIndex) ? startIndex : null,
      point:Array.isArray(point) && point.length >= 2 ? [Number(point[0]),Number(point[1])] : null
    };
  });
}

async function nearbyData(line) {
  const b = routeBbox(line);
  const [places, reports, osm, lun] = await Promise.all([
    query(`SELECT p.id,p.name,p.category,p.latitude,p.longitude,p.verification_status,p.last_verified_at,p.address,p.accessibility,p.description
      FROM places p WHERE p.longitude BETWEEN $1 AND $2 AND p.latitude BETWEEN $3 AND $4 AND p.verification_status <> 'rejected' LIMIT 1000`, [b.west,b.east,b.south,b.north]),
    query(`SELECT r.id,r.title,r.description,r.category,r.latitude,r.longitude,r.status,r.created_at,r.address,r.place_id
      FROM reports r WHERE r.longitude BETWEEN $1 AND $2 AND r.latitude BETWEEN $3 AND $4
      AND r.status IN ('new','review','confirmed','handed_off','needs_info') ORDER BY r.created_at DESC LIMIT 1000`, [b.west,b.east,b.south,b.north]),
    query(`SELECT osm_type,osm_id,name,place_type,latitude,longitude,wheelchair_status,last_seen_at
      FROM osm_accessibility_places WHERE longitude BETWEEN $1 AND $2 AND latitude BETWEEN $3 AND $4
      AND wheelchair_status IN ('limited','no') LIMIT 6000`, [b.west,b.east,b.south,b.north]),
    query(`SELECT id,title,kind,address,latitude,longitude,rating_authority,source_rating,notes,assessment,source_url,source_updated_at
      FROM lun_accessibility_records WHERE is_current=TRUE AND longitude BETWEEN $1 AND $2 AND latitude BETWEEN $3 AND $4
      ORDER BY source_updated_at DESC NULLS LAST LIMIT 6000`, [b.west,b.east,b.south,b.north])
  ]);
  const now = Date.now();
  const nearPlaces = places.rows.map(p => {const position=positionAlongRoute([Number(p.longitude),Number(p.latitude)],line);return { ...p, distance_m: Math.round(position.distance), route_position_m: position.position, kind: 'place', category_label: placeLabels[p.category] || 'Об’єкт' }})
    .filter(p => p.distance_m <= 35).map(p => ({ ...p, recently_verified: p.verification_status === 'confirmed' && p.last_verified_at && now - new Date(p.last_verified_at).getTime() <= 180 * 86400000, href: `/places#place-${p.id}` }));
  const nearReports = reports.rows.map(r => {const position=positionAlongRoute([Number(r.longitude),Number(r.latitude)],line);return { ...r, distance_m: Math.round(position.distance), route_position_m: position.position, kind: 'report', category_label: reportLabels[r.category] || 'Перешкода', recently_verified: false, verification_status: r.status }})
    .filter(r => r.distance_m <= 45).map(r => ({ ...r, href: `/reports/${r.id}` }));
  const nearbyOsm = osm.rows.map(p => {const position=positionAlongRoute([Number(p.longitude),Number(p.latitude)],line);return {...p,distance_m:Math.round(position.distance),route_position_m:position.position,kind:'osm',href:`https://www.openstreetmap.org/${encodeURIComponent(p.osm_type)}/${encodeURIComponent(p.osm_id)}`}})
    .filter(p=>p.distance_m<=60);
  const lunPlaces = lun.rows.map(p => {
    const position=positionAlongRoute([Number(p.longitude),Number(p.latitude)],line);
    const failedCriteria=(Array.isArray(p.assessment)?p.assessment:[]).flatMap(group=>(Array.isArray(group.criteria)?group.criteria:[]).filter(item=>item.value==='ні').map(item=>({category:group.title||'Критерій доступності',title:item.title||'Не відповідає критерію'})));
    const sourceBarrier=failedCriteria.length>0||/бар’єр|бар'єр|частково безбар/i.test(p.rating_authority||'');
    return {...p,distance_m:Math.round(position.distance),route_position_m:position.position,failed_criteria:failedCriteria,source_barrier:sourceBarrier,kind:'lun'};
  }).filter(p=>p.distance_m<=60);
  const lunIssues=lunPlaces.filter(p=>p.source_barrier);
  return { places: nearPlaces, reports: nearReports, osmPlaces:nearbyOsm, lunPlaces, lunIssues };
}

function assess(route, nearby, preferences) {
  const supportiveCategories = new Set(['ramp','elevator','accessible_entry','lowered_curb','tactile_paving','accessible_toilet','crossing','entrance']);
  const safePlaces = nearby.places.filter(p => p.recently_verified && supportiveCategories.has(p.category));
  const barriers = nearby.reports;
  const sourceIssues = nearby.lunIssues || [];
  const staleOrNewPlaces = nearby.places.filter(p => !p.recently_verified);
  let penalty = 0;
  const comparisonNotes = [];
  const mobilityFactor = preferences.mobility === 'wheelchair' ? 2 : preferences.mobility === 'limited' ? 1.5 : 1;
  for (const r of barriers) {
    const matchesStairs = /сход|сходин|ступен/i.test(`${r.title} ${r.description}`);
    penalty += (preferences.minimize_issues ? 5 : preferences.avoid_obstacles ? 4 : 2) * mobilityFactor;
    if (preferences.no_stairs && matchesStairs) penalty += 6 * mobilityFactor;
  }
  for (const item of sourceIssues) {
    penalty += (preferences.minimize_issues ? 4 : preferences.avoid_obstacles ? 3 : 1) * mobilityFactor;
  }
  if (barriers.length && (preferences.avoid_obstacles || preferences.minimize_issues)) comparisonNotes.push(`Поблизу маршруту є ${barriers.length} активних повідомлень спільноти.`);
  if (sourceIssues.length) comparisonNotes.push(`У моніторингу ЛУН / Мінрозвитку знайдено ${sourceIssues.length} об’єктів із критеріями доступності «ні» поблизу маршруту.`);
  if (preferences.mobility !== 'walking' && barriers.length) comparisonNotes.push('Для вибраного профілю мобільності проблемні повідомлення мають більшу вагу в порівнянні.');
  if (preferences.no_stairs && barriers.some(r => /сход|сходин|ступен/i.test(`${r.title} ${r.description}`))) comparisonNotes.push('Знайдено повідомлення зі згадкою сходів поруч із маршрутом.');
  for (const p of nearby.places.filter(x => x.category === 'obstacle' && x.verification_status === 'confirmed')) {
    const matchesStairs = /сход|сходин|ступен/i.test(`${p.name} ${p.description}`);
    penalty += (preferences.avoid_obstacles ? 5 : 2) * mobilityFactor;
    if (preferences.no_stairs && matchesStairs) penalty += 6 * mobilityFactor;
  }
  const bonus = safePlaces.reduce((sum,p) => {
    if (preferences.prefer_curbs && p.category === 'lowered_curb') return sum + 2;
    if (preferences.prefer_ramps && p.category === 'ramp') return sum + 2;
    if (preferences.prefer_entries && p.category === 'accessible_entry') return sum + 2;
    return sum;
  },0);
  for (const [enabled,category,label] of [[preferences.prefer_curbs,'lowered_curb','понижених бордюрів'],[preferences.prefer_ramps,'ramp','пандусів'],[preferences.prefer_entries,'accessible_entry','доступних входів']]) {
    const count=safePlaces.filter(p=>p.category===category).length;
    if(enabled&&count)comparisonNotes.push(`Поруч є ${count} нещодавно підтверджених об’єктів: ${label}.`);
  }
  const score = Math.max(0, 100 - penalty + bonus);
  const summary = route.properties?.summary || {};
  const distanceKm = Number(summary.distance || 0) / 1000;
  const quality = confidence(safePlaces, barriers.length + sourceIssues.length, distanceKm);
  return {
    distance_m: Number(summary.distance || 0), duration_s: Number(summary.duration || 0),
    score,
    quality, verified_infrastructure_count: safePlaces.length, barrier_count: barriers.length,
    osm_context_count:(nearby.osmPlaces||[]).length, osm_places:nearby.osmPlaces||[],
    lun_context_count:(nearby.lunPlaces||[]).length, lun_issue_count:sourceIssues.length, lun_issues:sourceIssues,
    unverified_or_outdated_count: staleOrNewPlaces.length,
    places: nearby.places, reports: barriers,
    explanation: comparisonNotes.length ? comparisonNotes.join(' ') : safePlaces.length ? `Поблизу маршруту є ${safePlaces.length} нещодавно підтверджених об’єктів, що показані для довідки.` : 'Поруч із маршрутом поки немає достатньо перевірених спостережень.',
    steps:routeSteps(route),
    geometry: route.geometry
  };
}

router.post('/plan', routeLimiter,
  body('origin.latitude').isFloat({ min: -90, max: 90 }).withMessage('Перевірте широту початкової точки.'),
  body('origin.longitude').isFloat({ min: -180, max: 180 }).withMessage('Перевірте довготу початкової точки.'),
  body('destination.latitude').isFloat({ min: -90, max: 90 }).withMessage('Перевірте широту пункту призначення.'),
  body('destination.longitude').isFloat({ min: -180, max: 180 }).withMessage('Перевірте довготу пункту призначення.'),
  body('preferences').optional().isObject().withMessage('Налаштування маршруту некоректні.'),
  validate, async (req,res,next) => {
    if (!process.env.OPENROUTESERVICE_API_KEY) return res.status(503).json({ error: 'Побудова маршруту не налаштована: додайте OPENROUTESERVICE_API_KEY у .env.' });
    const origin = [Number(req.body.origin.longitude),Number(req.body.origin.latitude)];
    const destination = [Number(req.body.destination.longitude),Number(req.body.destination.latitude)];
    if (Math.hypot(origin[0]-destination[0],origin[1]-destination[1]) < 0.0001) return res.status(400).json({ error: 'Початкова точка та місце призначення мають відрізнятися.' });
    const raw = req.body.preferences || {};
    const preferences = Object.fromEntries(['no_stairs','prefer_curbs','prefer_ramps','avoid_obstacles','prefer_entries','minimize_issues'].map(k => [k,raw[k] === true]));
    preferences.mobility = ['walking','wheelchair','limited'].includes(raw.mobility) ? raw.mobility : 'walking';
    const endpoint = 'https://api.heigit.org/openrouteservice/v2/directions/foot-walking/geojson';
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { Authorization: process.env.OPENROUTESERVICE_API_KEY, 'Content-Type': 'application/json', Accept: 'application/geo+json, application/json' },
        body: JSON.stringify({ coordinates: [origin,destination], instructions: true, alternative_routes: { target_count: 3, share_factor: 0.6, weight_factor: 1.4 } }),
        signal: AbortSignal.timeout(12000)
      });
      if (response.status === 429) return res.status(429).json({ error: 'Сервіс маршрутів досяг ліміту. Спробуйте пізніше.' });
      if (!response.ok) { console.error('OpenRouteService directions returned HTTP',response.status); return res.status(502).json({ error: response.status === 401 || response.status === 403 ? 'Сервіс маршрутів відхилив запит. Перевірте налаштування ключа OpenRouteService.' : 'Сервіс маршрутів тимчасово не відповідає.' }); }
      const data = await response.json();
      const features = Array.isArray(data.features) ? data.features : [];
      if (!features.length || features.some(f => !Array.isArray(f.geometry?.coordinates) || !f.geometry.coordinates.length)) return res.status(502).json({ error: 'Сервіс маршрутів не повернув коректну геометрію.' });
      const candidates = await Promise.all(features.slice(0,3).map(async f => ({ feature: f, nearby: await nearbyData(f.geometry.coordinates) })));
      const routes = candidates.map(({feature,nearby},i) => ({ id:`route-${i+1}`, ...assess(feature,nearby,preferences) }));
      routes.sort((a,b) => b.score - a.score || a.distance_m - b.distance_m);
      routes.forEach(route=>delete route.score);
      res.set('Cache-Control','no-store');
      res.json({ routes, preferences, provider: 'OpenRouteService foot-walking', advisory: 'Маршрут сформовано на основі доступних картографічних і громадських даних. Фактична доступність ділянок може відрізнятися. Перевіряйте інформацію перед поїздкою.', disclaimer: 'Пішохідний маршрут OpenRouteService не гарантує безбар’єрність. Параметри мобільності враховані лише під час порівняння наявних записів громади; сервіс побудови маршруту їх не застосовує.' });
    } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'AbortError') return res.status(504).json({ error: 'Побудова маршруту перевищила час очікування. Спробуйте ще раз.' });
      if (error instanceof TypeError) return res.status(502).json({ error: 'Не вдалося з’єднатися із сервісом маршрутів. Перевірте підключення й спробуйте ще раз.' });
      if (error instanceof SyntaxError) return res.status(502).json({ error: 'Сервіс маршрутів повернув некоректну відповідь. Спробуйте пізніше.' });
      next(error);
    }
  });

router.post('/feedback', feedbackLimiter, requireAuth,
  body('latitude').isFloat({ min:-90,max:90 }).withMessage('Перевірте широту місця проблеми.'),
  body('longitude').isFloat({ min:-180,max:180 }).withMessage('Перевірте довготу місця проблеми.'),
  body('category').custom(v => reportCategories.has(v)).withMessage('Оберіть тип проблеми.'),
  body('title').trim().isLength({ min:4,max:140 }).withMessage('Назва має містити від 4 до 140 символів.'),
  body('description').trim().isLength({ min:10,max:2000 }).withMessage('Опишіть проблему щонайменше 10 символами.'),
  body('idempotency_key').isUUID().withMessage('Оновіть форму перед надсиланням.'),
  validate, async (req,res,next) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)',[req.session.user.id]);
      const existing = await client.query('SELECT id FROM reports WHERE created_by=$1 AND submission_key=$2',[req.session.user.id,req.body.idempotency_key]);
      if (existing.rows[0]) { await client.query('COMMIT'); return res.status(200).json({ id: existing.rows[0].id, duplicate: true }); }
      const report = await client.query(`INSERT INTO reports(created_by,title,description,category,latitude,longitude,status,submission_key)
        VALUES($1,$2,$3,$4,$5,$6,'new',$7) RETURNING id`,[req.session.user.id,req.body.title.trim(),req.body.description.trim(),req.body.category,req.body.latitude,req.body.longitude,req.body.idempotency_key]);
      const event = await client.query(`INSERT INTO report_events(report_id,actor_id,event_type,status_to,comment,is_public)
        VALUES($1,$2,'created','new','Повідомлення надіслано з планувальника маршруту.',true) RETURNING id`,[report.rows[0].id,req.session.user.id]);
      await client.query(`INSERT INTO notifications(user_id,report_id,event_id,notification_type,title,body)
        VALUES($1,$2,$3,'report_received','Звернення отримано','Повідомлення про перешкоду на маршруті надіслано на перевірку.')`,[req.session.user.id,report.rows[0].id,event.rows[0].id]);
      await client.query('COMMIT');
      res.status(201).json({ id:report.rows[0].id, message:'Повідомлення додано до спільної системи перешкод.' });
    } catch (error) { await client.query('ROLLBACK').catch(()=>{}); next(error); }
    finally { client.release(); }
  });

module.exports = router;
