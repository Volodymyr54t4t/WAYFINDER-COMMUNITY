const express = require('express');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const rateLimit = require('express-rate-limit');
const { body, validationResult } = require('express-validator');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
const speechLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Забагато запитів на озвучення. Спробуйте пізніше.' } });

router.get('/status', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ enabled: Boolean(process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_VOICE_ID) });
});

router.post('/speech', speechLimiter, requireAuth,
  body('text').isString().trim().isLength({ min: 2, max: 280 }).withMessage('Текст для озвучення має містити від 2 до 280 символів.'),
  async (req, res, next) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
    if (!process.env.ELEVENLABS_API_KEY || !process.env.ELEVENLABS_VOICE_ID) return res.status(503).json({ error: 'ElevenLabs не налаштовано. Використайте системне озвучення браузера.' });
    try {
      const voiceId = encodeURIComponent(process.env.ELEVENLABS_VOICE_ID);
      const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}/stream?output_format=mp3_44100_128&enable_logging=false`, {
        method: 'POST',
        headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
        body: JSON.stringify({ text: req.body.text.trim(), model_id: process.env.ELEVENLABS_MODEL_ID || 'eleven_multilingual_v2' }),
        signal: AbortSignal.timeout(12000)
      });
      if (!response.ok) {
        let providerMessage = '';
        try {
          const details = await response.json();
          providerMessage = String(details?.detail?.message || details?.detail?.status || details?.message || '').slice(0, 180);
        } catch {}
        console.error('ElevenLabs speech failed:', response.status, providerMessage);
        const message = response.status === 401 || response.status === 403
          ? 'ElevenLabs відхилив API-ключ або доступ до цього голосу. Перевірте ключ і Voice ID.'
          : response.status === 402
            ? 'ElevenLabs вимагає оплату або на акаунті недостатньо кредитів. Поповніть баланс чи змініть тариф.'
          : response.status === 429
            ? 'ElevenLabs тимчасово обмежив запити або вичерпано ліміт акаунта.'
            : response.status === 422
              ? 'ElevenLabs не прийняв текст, голос або модель. Перевірте Voice ID та модель.'
              : 'ElevenLabs не зміг створити аудіо (HTTP ' + response.status + '). Перевірте ключ, Voice ID і ліміти акаунта.';
        return res.status([402, 429].includes(response.status) ? response.status : 502).json({ error: message });
      }
      res.set({ 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      // Forward ElevenLabs audio as it is generated instead of buffering the
      // complete MP3 in application memory. The API key stays server-side.
      await pipeline(Readable.fromWeb(response.body), res);
    } catch (error) {
      if (res.headersSent) return res.destroy(error);
      if (error.name === 'TimeoutError' || error.name === 'AbortError') return res.status(504).json({ error: 'ElevenLabs відповідає надто довго. Спробуйте системний голос.' });
      if (error instanceof TypeError) return res.status(502).json({ error: 'Не вдалося з’єднатися з ElevenLabs. Спробуйте системний голос.' });
      next(error);
    }
  });

module.exports = router;
