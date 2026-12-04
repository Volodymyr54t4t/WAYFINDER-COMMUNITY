const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {createVapidAuthorization,encryptWebPush}=require('../src/lib/web-push');

test('Web Push payload is encrypted into aes128gcm record format',()=>{
  const receiver=crypto.createECDH('prime256v1');receiver.generateKeys();
  const body=encryptWebPush({title:'Оновлення',body:'Тест'}, {keys:{p256dh:receiver.getPublicKey().toString('base64url'),auth:crypto.randomBytes(16).toString('base64url')}});
  assert.equal(body.readUInt32BE(16),4096);assert.equal(body[20],65);assert.ok(body.length>21+65+16);
});
test('VAPID authorization is audience scoped and ES256 signed',()=>{
  const pair=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}),endpoint='https://fcm.googleapis.com/send/demo';
  const auth=createVapidAuthorization(endpoint,{privateKey:pair.privateKey,publicKey:'public',subject:'mailto:contact@example.org'},1000000);
  const token=auth.match(/t=([^,]+)/)[1],parts=token.split('.');
  assert.equal(JSON.parse(Buffer.from(parts[1],'base64url')).aud,'https://fcm.googleapis.com');
  assert.equal(crypto.verify('sha256',Buffer.from(parts.slice(0,2).join('.')),{key:pair.publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(parts[2],'base64url')),true);
});
