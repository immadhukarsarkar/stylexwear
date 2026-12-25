require('dotenv').config();
const { getNetlifyCorsHeaders } = require('./_security');

exports.handler = async (event) => {
  const headers = getNetlifyCorsHeaders(event, 'GET, OPTIONS');

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }

  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  return {
    statusCode: 200,
    headers,
    body: JSON.stringify({ keyId: process.env.RAZORPAY_KEY_ID })
  };
};
