const { query } = require('../lib/db');

function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: 'Увійдіть, щоб виконати цю дію.' });
  next();
}

function requireCurrentRole(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: 'Увійдіть, щоб виконати цю дію.' });
  query('SELECT role FROM users WHERE id=$1', [req.session.user.id])
    .then(({ rows }) => {
      if (!rows[0]) {
        req.session.destroy(() => {});
        return res.status(401).json({ error: 'Обліковий запис недоступний. Увійдіть знову.' });
      }
      req.session.user.role = rows[0].role;
      next();
    })
    .catch(next);
}
function requireModerator(req, res, next) {
  requireCurrentRole(req, res, error => {
    if (error) return next(error);
    if (!['moderator', 'admin'].includes(req.session.user.role)) return res.status(403).json({ error: 'Ця дія доступна лише модераторам.' });
    next();
  });
}
function requireAdmin(req, res, next) {
  requireCurrentRole(req, res, error => {
    if (error) return next(error);
    if (req.session.user.role !== 'admin') return res.status(403).json({ error: 'Цей розділ доступний адміністраторам.' });
    next();
  });
}
module.exports = { requireAuth, requireModerator, requireAdmin };
