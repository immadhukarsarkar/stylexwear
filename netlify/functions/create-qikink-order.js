const coreHandler = require('../../api/create-qikink-order');

exports.handler = async (event) => {
  const headersObj = (event && event.headers) || {};
  const origin = headersObj.origin || headersObj.Origin || 'https://www.stylexwear.shop';
  const req = {
    method: event.httpMethod,
    headers: { origin },
    body: event.body ? JSON.parse(event.body) : {}
  };

  let outStatus = 200;
  const outHeaders = {};
  let outBody = '';

  const res = {
    setHeader: (k, v) => { outHeaders[k] = v; },
    status: (code) => { outStatus = code; return res; },
    json: (obj) => { outBody = JSON.stringify(obj); return res; },
    end: () => res
  };

  await coreHandler(req, res);
  return { statusCode: outStatus, headers: outHeaders, body: outBody };
};
