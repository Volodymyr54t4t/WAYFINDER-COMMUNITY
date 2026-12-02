require('dotenv').config();
const express=require('express');const session=require('express-session');const PgSession=require('connect-pg-simple')(session);const helmet=require('helmet');const rateLimit=require('express-rate-limit');const path=require('node:path');const crypto=require('node:crypto');const {pool}=require('./lib/db');
const app=express();const prod=process.env.NODE_ENV==='production';
if(!process.env.DATABASE_URL||!process.env.SESSION_SECRET||process.env.SESSION_SECRET.length<32){console.error('Set DATABASE_URL and SESSION_SECRET (at least 32 characters).');process.exit(1);}
if(process.env.TRUST_PROXY==='true')app.set('trust proxy',1);
app.disable('x-powered-by');app.use(helmet({strictTransportSecurity:prod?undefined:false,referrerPolicy:{policy:'strict-origin-when-cross-origin'},contentSecurityPolicy:{directives:{defaultSrc:["'self'"],scriptSrc:["'self'","https://unpkg.com"],styleSrc:["'self'","https://unpkg.com","https://fonts.googleapis.com","'unsafe-inline'"],imgSrc:["'self'",'data:','https://tile.openstreetmap.org','https://*.tile.openstreetmap.org'],connectSrc:["'self'"],fontSrc:["'self'","https://fonts.gstatic.com"],objectSrc:["'none'"],frameAncestors:["'none'"]}},crossOriginEmbedderPolicy:false}));
app.use(express.json({limit:'32kb'}));app.use(express.urlencoded({extended:false,limit:'32kb'}));
app.use(session({name:'wayfinder.sid',store:new PgSession({pool,tableName:'user_sessions',createTableIfMissing:true}),secret:process.env.SESSION_SECRET,resave:false,saveUninitialized:false,cookie:{httpOnly:true,sameSite:'lax',secure:prod,maxAge:7*24*60*60*1000}}));
app.use((req,res,next)=>{if(!req.session.csrfToken)req.session.csrfToken=crypto.randomBytes(32).toString('hex');if(['POST','PATCH','PUT','DELETE'].includes(req.method)){const token=req.get('x-csrf-token');if(!token||token!==req.session.csrfToken)return res.status(403).json({error:'Запит не пройшов перевірку безпеки. Оновіть сторінку.'});}next();});
app.use('/api/auth',rateLimit({windowMs:15*60*1000,limit:30,standardHeaders:true,legacyHeaders:false}),require('./routes/auth'));
app.use('/api/reports',require('./routes/reports'));
app.use('/api/notifications',require('./routes/notifications'));
app.use('/api',require('./routes/content'));
app.use('/uploads',express.static(path.join(__dirname,'../uploads'),{dotfiles:'deny',index:false,maxAge:'1h'}));
app.use(express.static(path.join(__dirname,'../public'),{index:false}));
app.get(['/','/map','/places','/reports','/reports/:id','/community','/account','/device','/analytics','/admin'],(req,res)=>res.sendFile(path.join(__dirname,'../public/index.html')));
app.use('/api',(req,res)=>res.status(404).json({error:'API-маршрут не знайдено.'}));
app.use((err,req,res,next)=>{console.error('Request failed:',err.message);if(err instanceof require('multer').MulterError)return res.status(400).json({error:err.code==='LIMIT_FILE_SIZE'?'Фото має бути не більшим за 5 МБ.':'Не вдалося завантажити фото.'});if(err.message.startsWith('Дозволені формати'))return res.status(400).json({error:err.message});if(!res.headersSent)res.status(500).json({error:'Не вдалося виконати запит. Спробуйте пізніше.'});});
const port=Number(process.env.PORT)||3000;app.listen(port,()=>console.log(`WAYFINDER COMMUNITY listening on http://localhost:${port}`));
