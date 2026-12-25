require('dotenv').config();
const Razorpay = require('razorpay');
const { getNetlifyCorsHeaders, validateOrderItemsAndAmount } = require('./_security');

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET
});

exports.handler = async (event) => {
  const headers = getNetlifyCorsHeaders(event, 'POST, OPTIONS');

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  try {
    const body = JSON.parse(event.body || '{}');
    const { amount, currency, receipt, items } = body;
    const amountPaise = Math.round(Number(amount));

    const check = validateOrderItemsAndAmount(items, amountPaise);
    if (!check.valid) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: check.error }) };
    }

    const options = {
      amount: amountPaise,
      currency: currency === 'INR' || !currency ? 'INR' : String(currency).slice(0, 5),
      receipt: String(receipt || `receipt_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40)
    };

    const order = await razorpay.orders.create(options);

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ order_id: order.id, amount: order.amount, currency: order.currency })
    };
  } catch (err) {
    console.error('[Razorpay Order Creation Error]', err);
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Failed to create Razorpay order' }) };
  }
};
