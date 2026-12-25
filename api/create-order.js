require('dotenv').config();
const Razorpay = require('razorpay');
const { applyCors, validateOrderItemsAndAmount } = require('./_security');

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET
});

module.exports = async (req, res) => {
  applyCors(req, res, 'POST, OPTIONS');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    const { amount, currency, receipt, items } = req.body || {};
    const amountPaise = Math.round(Number(amount));

    const check = validateOrderItemsAndAmount(items, amountPaise);
    if (!check.valid) {
      return res.status(400).json({ error: check.error });
    }

    const options = {
      amount: amountPaise,
      currency: currency === 'INR' || !currency ? 'INR' : String(currency).slice(0, 5),
      receipt: String(receipt || `receipt_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40)
    };

    const order = await razorpay.orders.create(options);

    return res.status(200).json({
      order_id: order.id,
      amount: order.amount,
      currency: order.currency
    });
  } catch (err) {
    console.error('[Razorpay Order Creation Error]', err);
    return res.status(500).json({ error: 'Failed to create Razorpay order' });
  }
};
