const express = require('express');
const crypto = require('node:crypto');
const rateLimit = require('express-rate-limit');
const { body, validationResult } = require('express-validator');
const { query } = require('../lib/db');

const router = express.Router();
const ready = () => Boolean(process.env.SPEEND_MERCHANT_UUID && process.env.SPEEND_MAIN_API_KEY);
const createLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 6, standardHeaders: true, legacyHeaders: false, message: { error: 'Забагато спроб створити рахунок. Спробуйте пізніше.' } });
const statusLimiter = rateLimit({ windowMs: 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false, message: { error: 'Зачекайте перед наступною перевіркою оплати.' } });

function paymentHeaders(bodyText) {
  const signature = crypto.createHash('md5').update(Buffer.from(bodyText).toString('base64') + process.env.SPEEND_MAIN_API_KEY).digest('hex');
  return { 'Content-Type': 'application/json', merchant: process.env.SPEEND_MERCHANT_UUID, sign: signature };
}
async function speendRequest(path, payload) {
  const bodyText = JSON.stringify(payload);
  const response = await fetch('https://api.speend.io' + path, {
    method: 'POST', headers: paymentHeaders(bodyText), body: bodyText, signal: AbortSignal.timeout(15000)
  });
  let data = {};
  try { data = await response.json(); } catch {}
  if (!response.ok) {
    const message = Array.isArray(data.errors) ? data.errors.join('; ') : data.error || data.message || '';
    const error = new Error(message || 'Speend тимчасово не створив рахунок. Спробуйте пізніше.');
    error.status = response.status;
    throw error;
  }
  return data;
}

router.get('/config', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ enabled: ready() });
});

router.post('/invoices', createLimiter,
  body('amount').isFloat({ min: 1, max: 500 }).withMessage('Вкажіть суму від 1 до 500 USD.'),
  async (req, res) => {
    if (!ready()) return res.status(503).json({ error: 'Криптооплату ще не налаштовано. Потрібні merchant UUID та основний API key Speend.' });
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
    const amount = Math.round(Number(req.body.amount) * 100) / 100;
    let order;
    try {
      const inserted = await query('INSERT INTO crypto_support_payments(amount_usd) VALUES($1) RETURNING provider_order_id,public_id', [amount]);
      order = inserted.rows[0];
      const payload = { amount, currency: 'USD', order_id: Number(order.provider_order_id), lifetime: 3600 };
      const publicUrl = process.env.PUBLIC_APP_URL;
      if (publicUrl) {
        const base = new URL(publicUrl);
        if (base.protocol !== 'https:') throw new Error('PUBLIC_APP_URL має використовувати HTTPS.');
        payload.url_return = new URL('/support?payment=' + encodeURIComponent(order.public_id), base).toString();
        payload.url_success = payload.url_return;
      }
      const invoice = await speendRequest('/payment/createPayment', payload);
      const invoiceUuid = String(invoice.uuid || '').trim();
      if (!invoiceUuid) throw new Error('Speend не повернув ідентифікатор рахунку.');
      const paymentUrl = new URL(String(invoice.url || ''));
      if (paymentUrl.protocol !== 'https:' || paymentUrl.hostname !== 'pay.speend.io') throw new Error('Speend повернув некоректне посилання на оплату.');
      const statuses = new Set(['process','check','wrong_amount_waiting','wrong_amount','paid','paid_over','cancel','locked','refund_processing','refund_failed','refund_success']);
      const initialStatus = statuses.has(String(invoice.status)) ? String(invoice.status) : 'process';
      await query(`UPDATE crypto_support_payments SET provider_uuid=$1,checkout_url=$2,status=$3,provider_status=$3,updated_at=now() WHERE public_id=$4`, [invoiceUuid, paymentUrl.toString(), initialStatus, order.public_id]);
      res.status(201).json({ id: order.public_id, checkoutUrl: paymentUrl.toString(), expiresAt: invoice.expired_at || null });
    } catch (error) {
      if (order) await query("UPDATE crypto_support_payments SET status='failed',provider_status='failed',updated_at=now() WHERE public_id=$1", [order.public_id]).catch(() => {});
      console.error('Speend invoice creation failed:', error.status || '', error.message);
      res.status(error.status === 422 ? 400 : 502).json({ error: error.status === 422 ? 'Speend відхилив параметри рахунку. Перевірте налаштування доступних валют у кабінеті Speend.' : error.message || 'Не вдалося створити крипторахунок.' });
    }
  });

router.post('/invoices/:id/status', statusLimiter, async (req, res) => {
  if (!ready()) return res.status(503).json({ error: 'Статус платежу недоступний: інтеграцію Speend не налаштовано.' });
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.id)) return res.status(400).json({ error: 'Неправильний ідентифікатор рахунку.' });
  try {
    const { rows } = await query('SELECT provider_uuid,status,amount_usd FROM crypto_support_payments WHERE public_id=$1', [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Рахунок не знайдено.' });
    if (!rows[0].provider_uuid) return res.json({ status: rows[0].status, amount: Number(rows[0].amount_usd) });
    const info = await speendRequest('/payment/info', { uuid: rows[0].provider_uuid });
    const allowedStatuses = new Set(['process','check','wrong_amount_waiting','wrong_amount','paid','paid_over','cancel','locked','refund_processing','refund_failed','refund_success']);
    const status = allowedStatuses.has(String(info.status)) ? String(info.status) : rows[0].status;
    await query('UPDATE crypto_support_payments SET status=$1,provider_status=$1,updated_at=now() WHERE public_id=$2', [status, req.params.id]);
    res.set('Cache-Control', 'no-store');
    res.json({ status, isFinal: Boolean(info.is_final), amount: Number(rows[0].amount_usd) });
  } catch (error) {
    console.error('Speend payment status check failed:', error.status || '', error.message);
    res.status(502).json({ error: 'Не вдалося перевірити платіж у Speend. Спробуйте ще раз.' });
  }
});

module.exports = router;
