const axios = require('axios');
const { Mt5Group } = require('../models');
const { getToken, connectManager } = require('../utils/tokenFetch');
const { getBaseUrl } = require('../utils/mt5Config');

/**
 * Fetch groups from MT5 external API and store in our DB
 */
const fetchAndStoreMt5Groups = async (req, res, next) => {
  try {
    const token = await getToken();

    const baseUrl = await getBaseUrl();
    const fetchGroups = () => axios.get(`${baseUrl}/Home/groupInfo/*`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      }
    });

    // The gateway reports "Manager is not connected" either in a 200 body or as an
    // HTTP 400 error (axios throws on 400), so check both before retrying.
    const isManagerNotConnected = (data) => {
      const str = typeof data === 'string' ? data : JSON.stringify(data || {});
      return str.toLowerCase().includes('manager is not connected');
    };

    let response;
    let needsLogin = false;
    try {
      response = await fetchGroups();
      console.log("🛠️ INITIAL MT5 API RESPONSE:", typeof response.data === 'string' ? response.data : JSON.stringify(response.data));
      needsLogin = isManagerNotConnected(response.data);
    } catch (err) {
      if (err.response && isManagerNotConnected(err.response.data)) {
        needsLogin = true;
      } else {
        throw err;
      }
    }

    if (needsLogin) {
      console.log('Manager not connected. Attempting login...');
      await connectManager(token);

      // Retry fetching groups
      response = await fetchGroups();
      console.log("🛠️ RETRY MT5 API RESPONSE:", typeof response.data === 'string' ? response.data : JSON.stringify(response.data));
    }

    let groupDeatails = response.data.groups; // Map the 'groups' array to our variable

    if (!groupDeatails || !Array.isArray(groupDeatails)) {
      console.error("🚨 CRITICAL: Invalid format from MT5 API.");
      console.error("🚨 EXPECTED { groups: [...] }");
      console.error("🚨 RECEIVED DATA:", typeof response.data === 'string' ? response.data : JSON.stringify(response.data));
      
      // If the response is actually an array itself, try parsing it
      if (Array.isArray(response.data)) {
         groupDeatails = response.data;
      } else {
         return res.status(400).json({ success: false, message: 'Invalid response format from external API', debug: response.data });
      }
    }

    const savedGroups = [];

    for (const group of groupDeatails) {
      const groupName = group.groupname; // API returns 'groupname' (lowercase)

      if (!groupName) continue;

      const [mt5Group, created] = await Mt5Group.findOrCreate({
        where: { groupName },
        defaults: { groupName },
      });

      if (created) {
        savedGroups.push(mt5Group);
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Groups processed successfully',
      newGroupsAdded: savedGroups.length,
      data: savedGroups,
    });
  } catch (error) {
    console.error('Error fetching/storing groups:', error.message);
    next(error);
  }
};

/**
 * Get all MT5 groups from local database
 */
const getAllMt5Groups = async (req, res, next) => {
  try {
    const groups = await Mt5Group.findAll({
      order: [['groupName', 'ASC']],
      attributes: ['id', 'groupName'],
    });

    return res.status(200).json({
      success: true,
      count: groups.length,
      data: groups,
    });
  } catch (error) {
    console.error('getAllMt5Groups error:', error);
    next(error);
  }
};

module.exports = {
  fetchAndStoreMt5Groups,
  getAllMt5Groups
};
