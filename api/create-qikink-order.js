require('dotenv').config();
const https = require('https');
const {
  applyCors,
  escapeHtml,
  escapeMarkdown,
  validateOrderItemsAndAmount,
  verifyRazorpaySignature
} = require('./_security');

async function notifyTelegram(payload, qikinkStatus) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return false;

  const itemsText = (payload.line_items || []).map(item =>
    `• ${Number(item.quantity) || 1}x Product ID: ${escapeMarkdown(item.product_id)} \\(Size: ${escapeMarkdown(item.size)}, Color: ${escapeMarkdown(item.color)}\\)`
  ).join('\n');
  const address = payload.shipping_address || {};

  const text = `🔔 *NEW ORDER RECEIVED*\n\n` +
    `*Order ID:* ${escapeMarkdown(payload.order_number)}\n` +
    `*Amount:* ₹${escapeMarkdown(payload.total_order_value)}\n` +
    `*Payment:* ${escapeMarkdown(payload.gateway)}\n` +
    `*Status:* ${escapeMarkdown(qikinkStatus)}\n\n` +
    `*Customer Details:*\n` +
    `• *Name:* ${escapeMarkdown(address.name)}\n` +
    `• *Phone:* ${escapeMarkdown(address.phone)}\n` +
    `• *Address:* ${escapeMarkdown(address.address)}, ${escapeMarkdown(address.city)}, ${escapeMarkdown(address.state)} \\- ${escapeMarkdown(address.pincode)}\n\n` +
    `*Order Items:*\n${itemsText}`;

  const urlObj = new URL(`https://api.telegram.org/bot${token}/sendMessage`);
  const options = {
    hostname: urlObj.hostname,
    port: 443,
    path: urlObj.pathname,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  };

  return new Promise((resolve) => {
    const req = https.request(options, (res) => {
      res.on('data', () => {});
      res.on('end', () => resolve(true));
    });
    req.setTimeout(4000, () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
    req.write(JSON.stringify({ chat_id: chatId, text, parse_mode: 'MarkdownV2' }));
    req.end();
  });
}

async function sendEmailAlert(payload, qikinkStatus) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return false;

  const address = payload.shipping_address || {};
  const itemsHtml = (payload.line_items || []).map(item =>
    `<li><strong>${Number(item.quantity) || 1}x</strong> Product ID: ${escapeHtml(item.product_id)} (Size: ${escapeHtml(item.size)}, Color: ${escapeHtml(item.color)})</li>`
  ).join('');

  const emailBody = {
    from: 'StyleXWear Orders <onboarding@resend.dev>',
    to: 'immadhukarsarkar@gmail.com',
    subject: `New Order Received: ${String(payload.order_number || '').replace(/[\r\n]/g, '')}`,
    html: `
      <div style="font-family: sans-serif; padding: 20px; color: #111;">
        <h2 style="color: #7c3aed; margin-bottom: 20px;">New Order Confirmed!</h2>
        <p><strong>Order ID:</strong> ${escapeHtml(payload.order_number)}</p>
        <p><strong>Amount:</strong> ₹${escapeHtml(payload.total_order_value)}</p>
        <p><strong>Payment Gateway:</strong> ${escapeHtml(payload.gateway)}</p>
        <p><strong>Status:</strong> ${escapeHtml(qikinkStatus)}</p>
        <h3 style="border-bottom: 1px solid #eee; padding-bottom: 8px;">Customer Details:</h3>
        <p>
          • <strong>Name:</strong> ${escapeHtml(address.name)}<br>
          • <strong>Phone:</strong> ${escapeHtml(address.phone)}<br>
          • <strong>Address:</strong> ${escapeHtml(address.address)}, ${escapeHtml(address.city)}, ${escapeHtml(address.state)} - ${escapeHtml(address.pincode)}
        </p>
        <h3 style="border-bottom: 1px solid #eee; padding-bottom: 8px;">Order Items:</h3>
        <ul>${itemsHtml}</ul>
      </div>
    `
  };

  const options = {
    hostname: 'api.resend.com',
    port: 443,
    path: '/emails',
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    }
  };

  return new Promise((resolve) => {
    const req = https.request(options, (res) => {
      res.on('data', () => {});
      res.on('end', () => resolve(true));
    });
    req.setTimeout(4000, () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
    req.write(JSON.stringify(emailBody));
    req.end();
  });
}

module.exports = async (req, res) => {
  applyCors(req, res, 'POST, OPTIONS');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    const payload = req.body || {};
    const address = payload.shipping_address || {};
    const gateway = String(payload.gateway || '').toUpperCase();

    if (!payload.order_number || !Array.isArray(payload.line_items) || payload.line_items.length === 0) {
      return res.status(400).json({ error: 'Invalid order payload' });
    }

    const cleanPhone = String(address.phone || '').replace(/\D/g, '');
    const cleanPin = String(address.pincode || '').replace(/\D/g, '');
    if (!address.name || !address.address || cleanPhone.length < 10 || cleanPin.length !== 6) {
      return res.status(400).json({ error: 'Valid shipping name, address, 10-digit phone, and 6-digit pincode are required' });
    }

    const amountPaise = Math.round(Number(payload.total_order_value) * 100);
    const priceCheck = validateOrderItemsAndAmount(payload.line_items, amountPaise);
    if (!priceCheck.valid) {
      return res.status(400).json({ error: priceCheck.error });
    }

    if (gateway === 'PREPAID') {
      const sigOk = verifyRazorpaySignature(
        payload.razorpay_order_id,
        payload.payment_id || payload.razorpay_payment_id,
        payload.razorpay_signature,
        process.env.RAZORPAY_KEY_SECRET
      );
      if (!sigOk) {
        return res.status(403).json({ error: 'Unverified prepaid payment signature' });
      }
    } else if (gateway !== 'COD') {
      return res.status(400).json({ error: 'Unsupported payment gateway' });
    }

    const statusText = 'Manual Processing (Qikink Disabled)';

    await Promise.all([
      notifyTelegram(payload, statusText).catch(err => console.error('Telegram Notify Error:', err)),
      sendEmailAlert(payload, statusText).catch(err => console.error('Email Send Error:', err))
    ]);

    return res.status(200).json({
      success: true,
      status: 'success',
      order_id: payload.order_number,
      message: 'Order created successfully. Merchant notified.'
    });
  } catch (err) {
    console.error('[Qikink Bypass Serverless Error]', err);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};
