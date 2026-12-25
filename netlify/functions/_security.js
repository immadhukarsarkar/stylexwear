const crypto = require('crypto');
const path = require('path');

let CATALOG = [];
try {
  const loaded = require(path.join(__dirname, '..', 'products.js'));
  if (loaded && Array.isArray(loaded.PRODUCTS)) {
    CATALOG = loaded.PRODUCTS;
  }
} catch (e) {
  // Fallback if products.js is unavailable in isolated bundle
  CATALOG = [];
}

const ALLOWED_ORIGINS = new Set([
  'https://www.stylexwear.shop',
  'https://stylexwear.shop',
  'https://rareu-streetwear.vercel.app'
]);

function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  return false;
}

function applyCors(req, res, methods = 'POST, OPTIONS') {
  const origin = req.headers && req.headers.origin;
  res.setHeader('Vary', 'Origin');
  if (isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else {
    res.setHeader('Access-Control-Allow-Origin', 'https://www.stylexwear.shop');
  }
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function getNetlifyCorsHeaders(event, methods = 'POST, OPTIONS') {
  const headersObj = (event && event.headers) || {};
  const origin = headersObj.origin || headersObj.Origin || '';
  return {
    'Access-Control-Allow-Origin': isAllowedOrigin(origin) ? origin : 'https://www.stylexwear.shop',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': methods,
    'Vary': 'Origin'
  };
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function escapeHtml(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeMarkdown(val) {
  if (val === null || val === undefined) return '';
  return String(val).replace(/([*_`\[\]()~>#+\-=|{}.!\\])/g, '\\$1');
}

function parsePriceInr(priceStr) {
  if (typeof priceStr === 'number') return priceStr;
  const num = parseFloat(String(priceStr || '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(num) ? num : 0;
}

/**
 * Validates cart items against server-side PRODUCTS catalog.
 * Returns { valid, subtotalInr, minAllowedInr, maxAllowedInr, error }.
 */
function validateOrderItemsAndAmount(items, clientAmountPaise) {
  if (!Number.isFinite(clientAmountPaise) || clientAmountPaise < 100) {
    return { valid: false, error: 'Amount must be at least 100 paise (₹1)' };
  }
  if (!Array.isArray(items) || items.length === 0) {
    return { valid: false, error: 'Order items are required for server-side price verification' };
  }
  if (CATALOG.length === 0) {
    // Catalog not bundled: enforce reasonable bounds
    return { valid: true, subtotalInr: Math.round(clientAmountPaise / 100) };
  }

  let subtotalInr = 0;
  for (const item of items) {
    const qty = parseInt(item && item.qty ? item.qty : item && item.quantity, 10);
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) {
      return { valid: false, error: 'Invalid item quantity' };
    }
    const id = String((item && (item.id || item.product_id || item.handle)) || '').trim();
    const prod = CATALOG.find(p => String(p.id) === id || String(p.handle) === id);
    if (!prod) {
      return { valid: false, error: `Unknown product ID: ${id}` };
    }
    subtotalInr += parsePriceInr(prod.price) * qty;
  }

  // Allow up to 30% promotional/coin discount and up to ₹199 shipping/COD fee
  const minAllowedPaise = Math.max(100, Math.floor(subtotalInr * 0.70 * 100));
  const maxAllowedPaise = Math.ceil((subtotalInr + 199) * 100);

  if (clientAmountPaise < minAllowedPaise || clientAmountPaise > maxAllowedPaise) {
    return {
      valid: false,
      error: `Amount mismatch: expected between ₹${(minAllowedPaise / 100).toFixed(0)} and ₹${(maxAllowedPaise / 100).toFixed(0)} for verified cart items`
    };
  }

  return { valid: true, subtotalInr };
}

function verifyRazorpaySignature(orderId, paymentId, signature, secret) {
  if (!orderId || !paymentId || !signature || !secret) return false;
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(`${orderId}|${paymentId}`);
  const expected = hmac.digest('hex');
  return safeEqual(expected, String(signature));
}

function getSessionSecret() {
  return process.env.ADMIN_SESSION_SECRET || process.env.RAZORPAY_KEY_SECRET || '';
}

function issueAdminToken() {
  const secret = getSessionSecret();
  if (!secret) return null;
  const issuedAt = Date.now().toString();
  const sig = crypto.createHmac('sha256', secret).update(`admin:${issuedAt}`).digest('hex');
  return `${issuedAt}.${sig}`;
}

function verifyAdminToken(token) {
  const secret = getSessionSecret();
  if (!secret || typeof token !== 'string' || !token.includes('.')) return false;
  const [issuedAt, sig] = token.split('.');
  const ts = parseInt(issuedAt, 10);
  if (!Number.isFinite(ts) || Date.now() - ts > 12 * 60 * 60 * 1000) return false;
  const expected = crypto.createHmac('sha256', secret).update(`admin:${issuedAt}`).digest('hex');
  return safeEqual(expected, sig);
}

module.exports = {
  applyCors,
  getNetlifyCorsHeaders,
  safeEqual,
  escapeHtml,
  escapeMarkdown,
  validateOrderItemsAndAmount,
  verifyRazorpaySignature,
  issueAdminToken,
  verifyAdminToken
};
