const multer = require('multer');
const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');

const uploadDir = path.join(__dirname, '../../uploads');
const extensions = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const imageUpload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (req, file, cb) => cb(null, crypto.randomUUID() + (extensions[file.mimetype] || '.bin'))
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 5 },
  fileFilter: (req, file, cb) => extensions[file.mimetype]
    ? cb(null, true)
    : cb(new Error('Дозволені формати фото: JPEG, PNG або WebP.'))
});
function filesOf(req) {
  if (req.file) return [req.file];
  if (Array.isArray(req.files)) return req.files;
  return Object.values(req.files || {}).flat();
}
async function verifyImages(req, res, next) {
  const files = filesOf(req);
  try {
    for (const file of files) {
      const handle = await fs.open(file.path, 'r');
      try {
        const bytes = Buffer.alloc(12);
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
        const b = bytes.subarray(0, bytesRead);
        const valid = file.mimetype === 'image/jpeg' ? b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
          : file.mimetype === 'image/png' ? b.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
            : b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP';
        if (!valid) throw new Error('Фото не відповідає формату JPEG, PNG або WebP.');
      } finally { await handle.close(); }
    }
    next();
  } catch (error) {
    await Promise.all(files.map(file => fs.unlink(file.path).catch(() => {})));
    res.status(400).json({ error: error.message || 'Не вдалося перевірити фото.' });
  }
}
async function removeUploadedFiles(req) {
  await Promise.all(filesOf(req).map(file => fs.unlink(file.path).catch(() => {})));
}
module.exports = { imageUpload, verifyImages, filesOf, removeUploadedFiles, uploadDir };
