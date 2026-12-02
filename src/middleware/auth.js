function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: 'Увійдіть, щоб виконати цю дію.' });
  next();
}
function requireAdmin(req, res, next) {
  if (!req.session.user || req.session.user.role !== 'admin') return res.status(403).json({ error: 'Цей розділ доступний адміністраторам.' });
  next();
}
module.exports = { requireAuth, requireAdmin };
