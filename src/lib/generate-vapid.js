const fs=require('node:fs');
const crypto=require('node:crypto');
const envPath='.env';
if(!fs.existsSync(envPath)){console.error('Спершу створіть .env із .env.example.');process.exit(1)}
const pair=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1',publicKeyEncoding:{format:'jwk',type:'spki'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
const rawPublic=Buffer.concat([Buffer.from([4]),Buffer.from(pair.publicKey.x,'base64url'),Buffer.from(pair.publicKey.y,'base64url')]).toString('base64url');
let content=fs.readFileSync(envPath,'utf8');
for(const [name,value] of [['VAPID_PUBLIC_KEY',rawPublic],['VAPID_PRIVATE_KEY',pair.privateKey]]){const escaped=String(value).replace(/\n/g,'\\n'),line=new RegExp(`^${name}=.*$`,'m');if(line.test(content))content=content.replace(line,`${name}=${escaped}`);else content+=`\n${name}=${escaped}\n`}
fs.writeFileSync(envPath,content,{mode:0o600});console.log('VAPID keys written to ignored .env. Keep the private key secret.');
