const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { isDemoAccessAllowed } = require('../src/lib/demo-access');

function loadDemo(){
  const listeners={};const session=new Map();const docListeners={};
  const context={
    window:{addEventListener:(name,fn)=>(listeners[name]=fn),dispatchEvent:event=>listeners[event.type]?.(event),scrollTo:()=>{}},
    document:{addEventListener:(name,fn)=>(docListeners[name]||=[]).push(fn),getElementById:()=>null,querySelector:()=>null},
    sessionStorage:{getItem:k=>session.get(k)||null,setItem:(k,v)=>session.set(k,v),removeItem:k=>session.delete(k)},
    CustomEvent:class{constructor(type,options={}){this.type=type;this.detail=options.detail}},crypto,location:{pathname:'/demo'},
    setInterval:()=>1,clearInterval:()=>{},requestAnimationFrame:fn=>fn(),console
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/js/demo.js'),'utf8'),context,{filename:'demo.js'});
  return {demo:context.window.WayfinderDemo,session,context};
}

test('demo access is opt-in locally and admin-only in production',()=>{
  assert.equal(isDemoAccessAllowed({enabled:false,production:false,user:null}),false);
  assert.equal(isDemoAccessAllowed({enabled:true,production:false,user:null}),true);
  assert.equal(isDemoAccessAllowed({enabled:true,production:true,user:{role:'member'}}),false);
  assert.equal(isDemoAccessAllowed({enabled:true,production:true,user:{role:'moderator'}}),false);
  assert.equal(isDemoAccessAllowed({enabled:true,production:true,user:{role:'admin'}}),true);
});

test('the ten-step ecosystem scenario links synthetic users, map, routes, device, reports, feed, analytics and achievements',()=>{
  const {demo,session}=loadDemo();demo.enter();assert.equal(demo.active,true);
  assert.equal(demo.state.users.length,6);assert.equal(demo.state.places.length,2);assert.equal(demo.state.reports.length,1);
  assert.ok(demo.state.users.every(p=>p.username.endsWith('_demo')));
  demo.start();assert.equal(demo.state.currentStep,0);assert.ok(demo.state.events.some(e=>e.type==='confirmation_demo'));
  demo.advance();assert.equal(demo.state.places.length,3);assert.match(demo.state.places[0].status,/Новий/);
  demo.advance();assert.equal(demo.state.routeBuilt,true);assert.equal(demo.routeTemplates.length,2);
  demo.advance();assert.equal(demo.state.device.online,false);assert.match(demo.state.device.status,/Симульований/);
  demo.advance();assert.equal(demo.state.simulatedObstacle,true);
  demo.advance();assert.equal(demo.state.reports.length,2);assert.match(demo.state.reports[0].status,/Нове/);
  demo.advance();assert.equal(demo.state.moderated,true);assert.match(demo.state.reports[0].status,/На перевірці/);
  demo.advance();assert.equal(demo.state.feedPublished,true);assert.ok(demo.state.comments.length>=2);
  demo.advance();assert.equal(demo.state.analyticsUpdated,true);
  demo.advance();assert.equal(demo.state.earned,true);assert.equal(demo.profile('sofia_demo').points,10);
  assert.equal(demo.state.places.some(p=>p.status==='Підтверджений'),false);
  assert.ok(session.has('wayfinder-demo-v1'));
  demo.exit();assert.equal(demo.active,false);assert.equal(session.has('wayfinder-demo-v1'),false);
});

test('manual demo edits stay in session state and do not verify synthetic places',()=>{
  const {demo}=loadDemo();demo.enter();const initialPlaces=demo.state.places.length,initialReports=demo.state.reports.length;
  demo.addPlace();demo.addReport();const place=demo.state.places[0];demo.confirmPlace(place.id);
  assert.equal(demo.state.places.length,initialPlaces+1);assert.equal(demo.state.reports.length,initialReports+1);
  assert.match(place.status,/Новий/);assert.equal(place.confirmedBy.length,1);
});

test('every platform demo page renders from the same synthetic state',()=>{
  const {demo,context}=loadDemo();demo.enter();
  const ui=context.window.WayfinderDemoUI;
  const pages=[ui.home(),ui.consolePage(),ui.mapPage(),ui.placesPage(),ui.reportsPage(),ui.reportDetailPage('00000000-0000-4000-8000-000000000021'),ui.communityPage(),ui.memberProfilePage('sofia_demo'),ui.accountPage(),ui.achievementsPage(),ui.routesPage(),ui.devicePage(),ui.analyticsPage(),ui.adminPage()];
  assert.equal(pages.length,14);
  for(const html of pages){assert.equal(typeof html,'string');assert.ok(html.length>100);assert.match(html,/Синтетична демонстрація|СИНТЕТИЧНІ ДАНІ|SIMULATION|ДЕМО-ДАНІ|ДЕМО-СЦЕНАРІЙ/)}
  assert.match(ui.routesPage(),/Ілюстративні/);
  assert.match(ui.devicePage(),/не підключений/);
});
