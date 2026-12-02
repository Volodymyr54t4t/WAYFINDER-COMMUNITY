const express=require('express');
const {query}=require('../lib/db');
const {requireAuth}=require('../middleware/auth');
const router=express.Router();
router.get('/',requireAuth,async(req,res,next)=>{try{const {rows}=await query(`SELECT id,report_id,notification_type,title,body,read_at,created_at FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100`,[req.session.user.id]);res.json({items:rows,unread:rows.filter(item=>!item.read_at).length});}catch(error){next(error);}});
router.patch('/read-all',requireAuth,async(req,res,next)=>{try{const {rowCount}=await query('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL',[req.session.user.id]);res.json({updated:rowCount});}catch(error){next(error);}});
router.patch('/:id([0-9a-fA-F-]{36})/read',requireAuth,async(req,res,next)=>{try{const {rows}=await query('UPDATE notifications SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND user_id=$2 RETURNING id,read_at',[req.params.id,req.session.user.id]);if(!rows[0])return res.status(404).json({error:'Сповіщення не знайдено.'});res.json({item:rows[0]});}catch(error){next(error);}});
module.exports=router;
