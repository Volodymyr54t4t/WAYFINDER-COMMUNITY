function isDemoAccessAllowed({ enabled, production, user }) {
  return enabled === true && (production !== true || user?.role === 'admin');
}

module.exports = { isDemoAccessAllowed };
