const axios = require('axios');
const { getMt5Config } = require('./mt5Config');

// Live calls (no explicit config) report to the health monitor; lazy require avoids a load cycle
const reportHealth = (component, ok, err) => {
  try { require('../services/mt5Health').report(component, ok, err); } catch { /* monitor not loaded */ }
};

/**
 * Gateway API token. Uses the active MT5 server (Settings → MT5 Servers) unless an explicit
 * config is passed (used by "Test connection" and the health probe).
 */
const getToken = async (config) => {
  const cfg = config || await getMt5Config();
  try {
    const response = await axios.post(`${cfg.baseUrl}/Home/token`, {
      userName: cfg.apiUsername,
      password: cfg.apiPassword,
    }, { timeout: config ? 15000 : 0 });

    const token = response.data.token || response.data;
    if (!config) reportHealth('api', true);
    return token;
  } catch (error) {
    console.error("❌ Error fetching token:", error.message);
    if (!config) reportHealth('api', false, error);
    const wrapped = new Error("Failed to fetch external API token");
    wrapped.cause = error;
    throw wrapped;
  }
};

const connectManager = async (token, config) => {
  const cfg = config || await getMt5Config();
  try {
    const response = await axios.post(`${cfg.baseUrl}/Home/login`, {
      mngId: Number(cfg.managerId || 0),
      pwd: cfg.managerPassword,
      srvIp: cfg.serverIp
    }, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      timeout: config ? 20000 : 0
    });

    console.log("🛠️ Manager connection response:", response.data);
    if (!config) reportHealth('manager', true);
    return response.data;
  } catch (error) {
    console.error("❌ Error connecting manager:", error.message);
    if (!config) reportHealth('manager', false, error);
    const wrapped = new Error("Failed to connect external API manager");
    wrapped.cause = error;
    throw wrapped;
  }
};

module.exports = {
  getToken,
  connectManager
};
