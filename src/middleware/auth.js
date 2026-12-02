function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: 'Увійдіть, щоб виконати цю дію.' });
  next();
}
function requireModerator(req, res, next) {
  if (!req.session.user || !['moderator', 'admin'].includes(req.session.user.role)) {
    return res.status(403).json({ error: 'Ця дія доступна лише модераторам.' });
  }
  next();
}
function requireAdmin(req, res, next) {
  if (!req.session.user || req.session.user.role !== 'admin') return res.status(403).json({ error: 'Цей розділ доступний адміністраторам.' });
  next();
}
module.exports = { requireAuth, requireModerator, requireAdmin };
