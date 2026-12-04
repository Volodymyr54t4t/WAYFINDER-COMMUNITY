const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const crypto = require('node:crypto');

const originalFetch = global.fetch;
const oldKey = process.env.OPENROUTESERVICE_API_KEY;
const testKey = 'route-test-secret-never-return-this';
const ids = new Map();
let providerMode = 'ok';
let providerRequest;
let reportInsert;
const fresh = new Date().toISOString();

const dbPath = require.resolve('../src/lib/db');
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: {
    query: async (sql, params=[]) => {
      if (sql.includes('SELECT id,email,display_name,role FROM users WHERE id=$1')) return { rows: [{ id: params[0], email: 'member@example.com', display_name: 'Test Member', role: 'member' }] };
      if (sql.includes('FROM places p')) return { rows: [
        { id:'00000000-0000-4000-8000-000000000011',name:'Пандус громади',category:'ramp',latitude:50.2549,longitude:28.6600,verification_status:'confirmed',last_verified_at:fresh,address:'',accessibility:'accessible',description:'' },
        { id:'00000000-0000-4000-8000-000000000012',name:'Неперевірений ліфт',category:'elevator',latitude:50.2550,longitude:28.6602,verification_status:'new',last_verified_at:null,address:'',accessibility:'unknown',description:'' }
      ] };
      if (sql.includes('FROM reports r')) return { rows: [
        { id:'00000000-0000-4000-8000-000000000021',title:'Заблокований прохід',description:'Прохід перекрито',category:'sidewalk_blocked',latitude:50.2551,longitude:28.6604,status:'new',created_at:fresh,address:'',place_id:null }
      ] };
      return { rows: [] };
    },
    pool: { connect: async () => ({
      query: async (sql,params=[]) => {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows:[] };
        if (sql.includes('pg_advisory_xact_lock')) return { rows:[] };
        if (sql.includes('SELECT id FROM reports WHERE created_by=$1 AND submission_key=$2')) return { rows: ids.has(params[1]) ? [{id:ids.get(params[1])}] : [] };
        if (sql.includes('INSERT INTO reports(')) { reportInsert={sql,params};const id=crypto.randomUUID();ids.set(params[6],id);return { rows:[{id}] }; }
        if (sql.includes('INSERT INTO report_events')) return { rows:[{id:crypto.randomUUID()}] };
        if (sql.includes('INSERT INTO notifications')) return { rows:[] };
        throw new Error(`Unexpected SQL in test: ${sql}`);
      }, release() {}
    }) }
  }
};
const routes = require('../src/routes/routes');
const app = express();
app.use(express.json());
app.use((req,res,next)=>{
  req.session=req.get('x-test-user')?{user:{id:'00000000-0000-4000-8000-000000000001',role:'member'}}:{};
  if(['POST','PATCH','PUT','DELETE'].includes(req.method)&&req.get('x-csrf-token')!=='test-csrf')return res.status(403).json({error:'csrf'});
  next();
});
app.use('/api/routes',routes);
let testApp;

test.before(async()=>{
  process.env.OPENROUTESERVICE_API_KEY=testKey;
  global.fetch=async(url,options)=>{
    providerRequest={url:String(url),options};
    if(providerMode==='network')throw new TypeError('network unavailable');
    if(providerMode==='error')return {ok:false,status:503};
    return {ok:true,status:200,json:async()=>({type:'FeatureCollection',features:[{type:'Feature',geometry:{type:'LineString',coordinates:[[28.6587,50.2547],[28.664,50.256]]},properties:{summary:{distance:1000,duration:800}}}]})};
  };
  testApp=app;
});
test.after(()=>{global.fetch=originalFetch;if(oldKey===undefined)delete process.env.OPENROUTESERVICE_API_KEY;else process.env.OPENROUTESERVICE_API_KEY=oldKey;delete require.cache[dbPath]});

function request(path,body,headers={}) { return new Promise(resolve=>{
  const req=Object.create(express.request);Object.assign(req,{app:testApp,method:'POST',url:path.replace('/api/routes',''),originalUrl:path,baseUrl:'/api/routes',params:{},query:{},body:body||{},headers:{host:'localhost',...Object.fromEntries(Object.entries(headers).map(([k,v])=>[k.toLowerCase(),v]))},socket:{remoteAddress:'127.0.0.1'},connection:{remoteAddress:'127.0.0.1'},session:headers['x-test-user']?{user:{id:'00000000-0000-4000-8000-000000000001',role:'member'}}:{}});
  Object.defineProperty(req,'ip',{value:'127.0.0.1',configurable:true});req.get=name=>req.headers[name.toLowerCase()];
  const res={app:testApp,req,locals:{},statusCode:200,headersSent:false,_headers:{}};
  res.setHeader=(key,value)=>{res._headers[key.toLowerCase()]=value};res.getHeader=key=>res._headers[key.toLowerCase()];res.set=()=>res;res.status=code=>{res.statusCode=code;return res};
  const finish=(bodyValue)=>{res.headersSent=true;const raw=typeof bodyValue==='string'?bodyValue:JSON.stringify(bodyValue);let json;try{json=JSON.parse(raw)}catch{}resolve({status:res.statusCode,body:json,raw})};res.json=bodyValue=>finish(bodyValue);res.send=bodyValue=>finish(bodyValue);res.end=bodyValue=>finish(bodyValue||'');
  if(req.get('x-csrf-token')!=='test-csrf'){res.statusCode=403;finish({error:'csrf'});return}
  routes.handle(req,res,error=>finish({error:error?.message||'not found'}));
 })}
const points={origin:{latitude:50.2547,longitude:28.6587},destination:{latitude:50.256,longitude:28.664}};

test('plans alternatives server-side, sends [longitude, latitude], matches only verified infrastructure',async()=>{
  const result=await request('/api/routes/plan',{...points,preferences:{avoid_obstacles:true,mobility:'wheelchair'}},{'x-csrf-token':'test-csrf'});
  assert.equal(result.status,200,result.raw);assert.equal(result.body.routes.length,1);
  assert.deepEqual(JSON.parse(providerRequest.options.body).coordinates,[[28.6587,50.2547],[28.664,50.256]]);
  assert.equal(providerRequest.options.method,'POST');assert.equal(providerRequest.options.headers.Authorization,testKey);
  assert.equal(result.body.routes[0].verified_infrastructure_count,1);assert.equal(result.body.routes[0].barrier_count,1);
  assert.equal(result.body.routes[0].unverified_or_outdated_count,1);
  assert.equal(result.body.routes[0].quality.level,'partial');
  assert.equal(result.raw.includes(testKey),false);assert.equal(result.body.disclaimer.includes('не гарантує безбар’єрність'),true);
});

test('rejects invalid coordinates before contacting provider',async()=>{
  const result=await request('/api/routes/plan',{origin:{latitude:93,longitude:28},destination:points.destination},{'x-csrf-token':'test-csrf'});
  assert.equal(result.status,400);assert.match(result.body.error,/широту/);
});

test('reports missing key, upstream errors and network failures without exposing secrets',async()=>{
  delete process.env.OPENROUTESERVICE_API_KEY;
  let result=await request('/api/routes/plan',points,{'x-csrf-token':'test-csrf'});assert.equal(result.status,503);
  process.env.OPENROUTESERVICE_API_KEY=testKey;providerMode='error';const log=console.error;console.error=()=>{};try{result=await request('/api/routes/plan',points,{'x-csrf-token':'test-csrf'})}finally{console.error=log}assert.equal(result.status,502);assert.equal(result.raw.includes(testKey),false);
  providerMode='network';result=await request('/api/routes/plan',points,{'x-csrf-token':'test-csrf'});assert.equal(result.status,502);assert.equal(result.raw.includes(testKey),false);providerMode='ok';
});

test('route feedback requires login and CSRF and creates an ordinary new community report once',async()=>{
  const data={latitude:50.255,longitude:28.66,category:'sidewalk_blocked',title:'Перекритий тротуар',description:'На тротуарі стоїть огорожа.',idempotency_key:crypto.randomUUID()};
  let result=await request('/api/routes/feedback',data,{'x-csrf-token':'test-csrf'});assert.equal(result.status,401);
  result=await request('/api/routes/feedback',data,{'x-test-user':'1'});assert.equal(result.status,403);
  result=await request('/api/routes/feedback',data,{'x-test-user':'1','x-csrf-token':'test-csrf'});assert.equal(result.status,201);assert.equal(reportInsert.params[3],'sidewalk_blocked');assert.equal(reportInsert.params[4],50.255);assert.match(reportInsert.sql,/'new'/);
  const duplicate=await request('/api/routes/feedback',data,{'x-test-user':'1','x-csrf-token':'test-csrf'});assert.equal(duplicate.status,200);assert.equal(duplicate.body.duplicate,true);
});
