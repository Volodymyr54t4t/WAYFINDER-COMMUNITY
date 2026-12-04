const express = require('express');
const bcrypt = require('bcryptjs');
const { body, validationResult } = require('express-validator');
const crypto = require('node:crypto');
const { query } = require('../lib/db');
const router = express.Router();
const validate = (req,res,next) => { const errors=validationResult(req); if(!errors.isEmpty()) return res.status(400).json({error:errors.array()[0].msg}); next(); };
router.get('/me',(req,res)=>res.json({user:req.session.user||null,csrfToken:req.session.csrfToken}));
router.post('/register',body('email').isEmail().withMessage('Вкажіть коректну електронну адресу.').normalizeEmail(),body('password').isLength({min:10,max:72}).withMessage('Пароль має містити щонайменше 10 символів.'),body('displayName').trim().isLength({min:2,max:80}).withMessage('Ім’я має містити від 2 до 80 символів.'),validate,async(req,res,next)=>{
 try {
  const hash=await bcrypt.hash(req.body.password,12);
  const {rows}=await query('INSERT INTO users(email,password_hash,display_name) VALUES($1,$2,$3) RETURNING id,email,display_name,role',[req.body.email,hash,req.body.displayName]);
  req.session.regenerate(error=>{
   if(error)return next(error);
   req.session.user=rows[0];
   req.session.csrfToken=crypto.randomBytes(32).toString('hex');
   res.status(201).json({user:rows[0],csrfToken:req.session.csrfToken});
  });
 } catch(e){ if(e.code==='23505')return res.status(409).json({error:'Ця адреса вже зареєстрована.'}); next(e); }
});
router.post('/login',body('email').isEmail().withMessage('Вкажіть коректну електронну адресу.').normalizeEmail(),body('password').isString().isLength({min:1,max:72}),validate,async(req,res,next)=>{try{const {rows}=await query('SELECT id,email,password_hash,display_name,role FROM users WHERE email=$1',[req.body.email]);if(!rows[0]||!await bcrypt.compare(req.body.password,rows[0].password_hash))return res.status(401).json({error:'Неправильна адреса або пароль.'});const u=rows[0];delete u.password_hash;req.session.regenerate(err=>{if(err)return next(err);req.session.user=u;req.session.csrfToken=crypto.randomBytes(32).toString('hex');res.json({user:u,csrfToken:req.session.csrfToken});});}catch(e){next(e);}});
router.post('/logout',(req,res,next)=>req.session.destroy(e=>e?next(e):res.clearCookie('wayfinder.sid').json({ok:true})));
module.exports=router;
