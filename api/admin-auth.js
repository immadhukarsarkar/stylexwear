require('dotenv').config();
const { applyCors, safeEqual, issueAdminToken, verifyAdminToken } = require('./_security');

module.exports = async (req, res) => {
  applyCors(req, res, 'POST, OPTIONS');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    const { action, passkey, token } = req.body || {};

    if (action === 'verify_token') {
      const valid = verifyAdminToken(token);
      return res.status(valid ? 200 : 401).json({ valid });
    }

    const expectedPasskey = process.env.ADMIN_PASSKEY;
    if (!expectedPasskey) {
      return res.status(503).json({ error: 'Admin passkey is not configured on server' });
    }

    if (!passkey || !safeEqual(String(passkey), expectedPasskey)) {
      return res.status(401).json({ success: false, error: 'Invalid master passkey' });
    }

    const sessionToken = issueAdminToken();
    return res.status(200).json({ success: true, token: sessionToken });
  } catch (err) {
    console.error('[Admin Auth Error]', err);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};
