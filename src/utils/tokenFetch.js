const axios = require('axios');
const { getMt5Config } = require('./mt5Config');

/**
 * Gateway API token. Uses the active MT5 server (Settings → MT5 Servers) unless an explicit
 * config is passed (used by "Test connection" before a server is activated).
 */
const getToken = async (config) => {
  const cfg = config || await getMt5Config();
  try {
    const response = await axios.post(`${cfg.baseUrl}/Home/token`, {
      userName: cfg.apiUsername,
      password: cfg.apiPassword,
    }, { timeout: config ? 15000 : 0 });

    // The structure returned by your external API may vary slightly. Assuming response.data.token is correct based on provided code.
    const token = response.data.token || response.data;
    return token;
  } catch (error) {
    console.error("❌ Error fetching token:", error.message);
    throw new Error("Failed to fetch external API token");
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

    // The structure depends on the API. Just checking if it threw an error.
    console.log("🛠️ Manager connection response:", response.data);
    return response.data;
  } catch (error) {
    console.error("❌ Error connecting manager:", error.message);
    throw new Error("Failed to connect external API manager");
  }
};

module.exports = {
  getToken,
  connectManager
};
