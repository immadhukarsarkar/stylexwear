require('dotenv').config();
const https = require('https');
const {
  applyCors,
  escapeHtml,
  escapeMarkdown,
  validateOrderItemsAndAmount,
  verifyRazorpaySignature
} = require('./_security');

function httpsJson(url, method, headers, bodyStr) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname,
      port: 443,
      path: u.pathname + u.search,
      method,
      headers
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(data) });
        } catch {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });
    req.setTimeout(8000, () => { req.destroy(); reject(new Error('Request timeout')); });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function getQikinkToken(baseUrl) {
  const clientId = process.env.QIKINK_CLIENT_ID;
  const clientSecret = process.env.QIKINK_CLIENT_SECRET;
  if (clientId && clientSecret) {
    const form = new URLSearchParams({ ClientId: clientId, client_secret: clientSecret }).toString();
    const res = await httpsJson(`${baseUrl}/api/token`, 'POST', {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(form)
    }, form);
    if (res.status === 200 && res.body && res.body.Accesstoken) {
      return res.body.Accesstoken;
    }
  }
  return process.env.QIKINK_ACCESS_TOKEN || '';
}

async function submitOrderToQikink(payload) {
  const baseUrl = (process.env.QIKINK_BASE_URL || 'https://sandbox.qikink.com').replace(/\/+$/, '');
  const clientId = process.env.QIKINK_CLIENT_ID;
  if (!clientId) {
    return { ok: false, statusText: 'Qikink Client ID not configured' };
  }

  const token = await getQikinkToken(baseUrl);
  if (!token) {
    return { ok: false, statusText: 'Failed to authenticate with Qikink API' };
  }

  const addr = payload.shipping_address || {};
  const nameParts = String(addr.name || 'Customer').trim().split(/\s+/);
  const firstName = nameParts[0] || 'Customer';
  const lastName = nameParts.slice(1).join(' ') || '';
  const cleanOrderNo = String(payload.order_number || `SXW_${Date.now()}`).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 15);
  const isLive = baseUrl.includes('api.qikink.com');

  const buildOrderBody = (useMyProducts) => ({
    order_number: cleanOrderNo,
    qikink_shipping: Number(payload.qikink_shipping) === 0 ? 0 : 1,
    gateway: String(payload.gateway || '').toUpperCase() === 'COD' ? 'COD' : 'Prepaid',
    total_order_value: Math.round(Number(payload.total_order_value) || 0),
    line_items: (payload.line_items || []).map((item, idx) => {
      const unitPrice = Math.round(Number(item.price) || Number(payload.total_order_value) || 499);
      const qty = Math.max(1, Math.min(100, Number(item.quantity || item.qty) || 1));
      if (useMyProducts && item.store_sku) {
        return {
          search_from_my_products: 1,
          quantity: qty,
          sku: String(item.store_sku).slice(0, 50),
          price: unitPrice
        };
      }
      const imgUrl = String(item.image || '').startsWith('http')
        ? item.image
        : `https://www.stylexwear.shop/${String(item.image || 'images/studio/essential-black-tee.jpg').replace(/^\/+/, '')}`;
      return {
        search_from_my_products: 0,
        print_type_id: 1,
        quantity: qty,
        sku: String(item.sku || item.product_id || 'UOsMRnHs-Bk-M').slice(0, 50),
        price: unitPrice,
        designs: [{
          design_code: String(item.design_code || `SXW_${idx + 1}`).slice(0, 20),
          width_inches: 10,
          height_inches: 12,
          placement_sku: 'fr',
          design_link: imgUrl.slice(0, 512),
          mockup_link: imgUrl.slice(0, 512)
        }]
      };
    }),
    shipping_address: {
      first_name: firstName,
      last_name: lastName,
      address1: String(addr.address || '').slice(0, 90),
      phone: String(addr.phone || '').replace(/\D/g, '').slice(-10),
      email: String(addr.email || 'orders@stylexwear.shop'),
      city: String(addr.city || 'New Delhi'),
      zip: Number(String(addr.pincode || '110001').replace(/\D/g, '')) || 110001,
      province: String(addr.state || 'Delhi'),
      country_code: 'IN'
    }
  });

  const headers = (bodyStr) => ({
    'Content-Type': 'application/json',
    'ClientId': clientId,
    'Accesstoken': token,
    'Content-Length': Buffer.byteLength(bodyStr)
  });

  // On Live API, try search_from_my_products=1 first; on Sandbox or fallback, use search_from_my_products=0
  let bodyStr = JSON.stringify(buildOrderBody(isLive));
  let res = await httpsJson(`${baseUrl}/api/order/create`, 'POST', headers(bodyStr), bodyStr);

  if (isLive && res.status !== 200) {
    bodyStr = JSON.stringify(buildOrderBody(false));
    res = await httpsJson(`${baseUrl}/api/order/create`, 'POST', headers(bodyStr), bodyStr);
  }

  if (res.status === 200 && res.body && res.body.order_id) {
    const envLabel = isLive ? 'LIVE' : 'SANDBOX';
    return {
      ok: true,
      qikinkOrderId: res.body.order_id,
      statusText: `Synced to Qikink ${envLabel} (ID: ${res.body.order_id})`
    };
  }

  return {
    ok: false,
    error: (res.body && (res.body.error || res.body.message)) || `Qikink HTTP ${res.status}`,
    statusText: `Qikink Sync Failed (${(res.body && res.body.error) || res.status})`
  };
}

async function notifyTelegram(payload, qikinkStatus) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return false;

  const itemsText = (payload.line_items || []).map(item =>
    `• ${Number(item.quantity) || 1}x ${escapeMarkdown(item.sku || item.product_id)} \\(Size: ${escapeMarkdown(item.size)}, Color: ${escapeMarkdown(item.color)}\\)`
  ).join('\n');
  const address = payload.shipping_address || {};

  const text = `🔔 *NEW ORDER RECEIVED*\n\n` +
    `*Order ID:* ${escapeMarkdown(payload.order_number)}\n` +
    `*Amount:* ₹${escapeMarkdown(payload.total_order_value)}\n` +
    `*Payment:* ${escapeMarkdown(payload.gateway)}\n` +
    `*Qikink:* ${escapeMarkdown(qikinkStatus)}\n\n` +
    `*Customer Details:*\n` +
    `• *Name:* ${escapeMarkdown(address.name)}\n` +
    `• *Phone:* ${escapeMarkdown(address.phone)}\n` +
    `• *Address:* ${escapeMarkdown(address.address)}, ${escapeMarkdown(address.city)}, ${escapeMarkdown(address.state)} \\- ${escapeMarkdown(address.pincode)}\n\n` +
    `*Order Items:*\n${itemsText}`;

  return httpsJson(`https://api.telegram.org/bot${token}/sendMessage`, 'POST', {
    'Content-Type': 'application/json'
  }, JSON.stringify({ chat_id: chatId, text, parse_mode: 'MarkdownV2' })).then(() => true).catch(() => false);
}

async function sendEmailAlert(payload, qikinkStatus) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return false;

  const address = payload.shipping_address || {};
  const itemsHtml = (payload.line_items || []).map(item =>
    `<li><strong>${Number(item.quantity) || 1}x</strong> ${escapeHtml(item.sku || item.product_id)} (Size: ${escapeHtml(item.size)}, Color: ${escapeHtml(item.color)})</li>`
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
        <p><strong>Qikink Status:</strong> ${escapeHtml(qikinkStatus)}</p>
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

  return httpsJson('https://api.resend.com/emails', 'POST', {
    'Authorization': `Bearer ${apiKey}`,
    'Content-Type': 'application/json'
  }, JSON.stringify(emailBody)).then(() => true).catch(() => false);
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

    const qikinkRes = await submitOrderToQikink(payload).catch(err => ({
      ok: false,
      statusText: `Qikink Error: ${err.message}`
    }));

    await Promise.all([
      notifyTelegram(payload, qikinkRes.statusText).catch(err => console.error('Telegram Notify Error:', err)),
      sendEmailAlert(payload, qikinkRes.statusText).catch(err => console.error('Email Send Error:', err))
    ]);

    return res.status(200).json({
      success: true,
      status: 'success',
      order_id: payload.order_number,
      qikink_synced: qikinkRes.ok,
      qikink_order_id: qikinkRes.qikinkOrderId || null,
      message: qikinkRes.ok
        ? `Order created and synced to Qikink (ID: ${qikinkRes.qikinkOrderId})`
        : 'Order created and merchant notified.'
    });
  } catch (err) {
    console.error('[Qikink Order Serverless Error]', err);
    return res.status(500).json({ error: 'Internal Server Error' });
  }
};
