require('dotenv').config();
const { applyCors } = require('./_security');

module.exports = (req, res) => {
  applyCors(req, res, 'GET, OPTIONS');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  res.status(200).json({
    keyId: process.env.RAZORPAY_KEY_ID
  });
};
