require('dotenv').config();
const { getNetlifyCorsHeaders, safeEqual, issueAdminToken, verifyAdminToken } = require('./_security');

exports.handler = async (event) => {
  const headers = getNetlifyCorsHeaders(event, 'POST, OPTIONS');

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  try {
    const { action, passkey, token } = JSON.parse(event.body || '{}');

    if (action === 'verify_token') {
      const valid = verifyAdminToken(token);
      return { statusCode: valid ? 200 : 401, headers, body: JSON.stringify({ valid }) };
    }

    const expectedPasskey = process.env.ADMIN_PASSKEY;
    if (!expectedPasskey) {
      return { statusCode: 503, headers, body: JSON.stringify({ error: 'Admin passkey is not configured on server' }) };
    }

    if (!passkey || !safeEqual(String(passkey), expectedPasskey)) {
      return { statusCode: 401, headers, body: JSON.stringify({ success: false, error: 'Invalid master passkey' }) };
    }

    const sessionToken = issueAdminToken();
    return { statusCode: 200, headers, body: JSON.stringify({ success: true, token: sessionToken }) };
  } catch (err) {
    console.error('[Admin Auth Error]', err);
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Internal Server Error' }) };
  }
};
