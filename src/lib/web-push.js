const crypto = require('node:crypto');
const { query } = require('./db');

const b64url = value => Buffer.from(value).toString('base64url');
const hkdf = (ikm, salt, info, length) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, length));
const hkdfExpand = (prk, info, length) => { let out=Buffer.alloc(0),prev=Buffer.alloc(0); for(let i=1;out.length<length;i++){prev=crypto.createHmac('sha256',prk).update(Buffer.concat([prev,info,Buffer.from([i])])).digest();out=Buffer.concat([out,prev])}return out.subarray(0,length)};

function vapidConfig() {
  const privatePem = process.env.VAPID_PRIVATE_KEY?.replace(/\\n/g, '\n');
  const publicKey = process.env.VAPID_PUBLIC_KEY || '';
  if (!privatePem || !publicKey || !process.env.VAPID_SUBJECT) return null;
  return { privateKey: crypto.createPrivateKey(privatePem), publicKey, subject: process.env.VAPID_SUBJECT };
}

function createVapidAuthorization(endpoint, config, now = Date.now()) {
  const audience = new URL(endpoint).origin;
  const head = b64url(JSON.stringify({ alg: 'ES256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({ aud: audience, exp: Math.floor(now / 1000) + 12 * 60 * 60, sub: config.subject }));
  const input = `${head}.${claims}`;
  const signature = crypto.sign('sha256', Buffer.from(input), { key: config.privateKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${input}.${b64url(signature)}, k=${config.publicKey}`;
}

function encryptWebPush(payload, subscription) {
  const receiverPublic = Buffer.from(subscription.keys.p256dh, 'base64url');
  const authSecret = Buffer.from(subscription.keys.auth, 'base64url');
  if (receiverPublic.length !== 65 || receiverPublic[0] !== 4 || authSecret.length !== 16) throw new Error('Invalid Web Push subscription keys');
  const ecdh = crypto.createECDH('prime256v1');
  const senderPublic = ecdh.generateKeys();
  const sharedSecret = ecdh.computeSecret(receiverPublic);
  const authPrk = hkdf(sharedSecret, authSecret, Buffer.from('Content-Encoding: auth\0'), 32);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), receiverPublic, senderPublic]);
  const inputKey = hkdfExpand(authPrk, keyInfo, 32);
  const salt = crypto.randomBytes(16);
  const cek = hkdf(inputKey, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(inputKey, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(JSON.stringify(payload)), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header[20] = senderPublic.length;
  return Buffer.concat([header, senderPublic, ciphertext]);
}

async function sendUserPush(userId, title, body, route = '/account') {
  const config = vapidConfig();
  if (!config) return { sent: 0, configured: false };
  const safeRoute = typeof route === 'string' && route.startsWith('/') && !route.startsWith('//') ? route : '/account';
  const { rows } = await query('SELECT id,endpoint,p256dh,auth_secret FROM push_subscriptions WHERE user_id=$1', [userId]);
  let sent = 0;
  for (const subscription of rows) {
    try {
      const endpoint = new URL(subscription.endpoint);
      if (endpoint.protocol !== 'https:') continue;
      const response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          Authorization: createVapidAuthorization(endpoint.href, config),
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: '60',
          Urgency: 'normal'
        },
        body: encryptWebPush({ title, body, url: safeRoute }, { keys: { p256dh: subscription.p256dh, auth: subscription.auth_secret } }),
        signal: AbortSignal.timeout(5000)
      });
      if (response.status === 404 || response.status === 410) {
        await query('DELETE FROM push_subscriptions WHERE id=$1', [subscription.id]);
      } else if (response.ok) sent++;
    } catch (error) {
      console.error('Web Push delivery failed:', error.message);
    }
  }
  return { sent, configured: true };
}

module.exports = { vapidConfig, createVapidAuthorization, encryptWebPush, sendUserPush };
