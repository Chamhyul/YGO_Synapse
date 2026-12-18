'use strict';
const { readFile } = require('node:fs/promises');
const cheerio = require('cheerio');
const { createAdminProxy, createLocalAdminRenderer } = require('./admin-services/adminTransport');

async function template(name) {
  const html = await readFile(__dirname + '/admin-templates/' + name + '.html', 'utf8');
  if (name !== 'home' && name !== 'overframes') return html;
  const $ = cheerio.load(html);
  if (name === 'home') $('html').attr('data-inquiries-disabled', '');
  $('#overframe-environment').removeAttr('hidden');
  return $.html();
}

// 기존 Functions 중계의 응답 인터페이스만 연결한다. 스트리밍은 Node 응답을 그대로 쓴다.
function adaptResponse(res) {
  res.set = (key, value) => { res.setHeader(key, value); return res; };
  res.status = code => { res.statusCode = code; return res; };
  res.type = type => res.set('Content-Type', type === 'html' ? 'text/html; charset=utf-8' : type);
  res.json = data => res.type('application/json; charset=utf-8').end(JSON.stringify(data));
  res.send = data => {
    if (!res.hasHeader('Content-Type')) res.type('text/plain; charset=utf-8');
    return res.end(data);
  };
}

function createLocalAdmin({ allowedOrigins, fetchImpl, reviewOptions,
  reviewEnabled = process.env.TRANSITION_LOCAL_OVERFRAME_REVIEW === '1' }) {
  const review = reviewEnabled
    ? require('./local-overframes.cjs').createLocalReview({ fetchImpl, template, ...reviewOptions }) : null;
  const proxy = createAdminProxy({ fetchImpl, renderDocument: createLocalAdminRenderer(template, { overframesEnabled: !!review }) });
  return async (req, res) => {
    adaptResponse(res);
    res.set('Cache-Control', 'private, no-store').set('Content-Security-Policy', "frame-ancestors 'none'");
    const reject = code => res.status(code).json({ success: false });
    const origin = 'https://' + req.headers.host;
    if (!req.socket.encrypted || !allowedOrigins.includes(origin) ||
        (req.headers.origin && req.headers.origin !== origin) ||
        req.headers['x-forwarded-host'] || req.headers['x-forwarded-proto']) return reject(403);
    req.protocol = 'https';
    const url = new URL(req.url, origin);
    const reviewRoute = /^\/admin\/(?:overframes|api\/overframes|overframe-media)(?:\/|$)/.test(url.pathname);
    if (reviewRoute && !review) return reject(404);
    if (req.method === 'POST') {
      if (req.headers.origin !== origin || !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return reject(403);
      const parts = [];
      let size = 0;
      for await (const part of req) {
        size += part.length;
        if (size > 10 * 1024 * 1024) return reject(413);
        parts.push(part);
      }
      try { req.body = JSON.parse(Buffer.concat(parts).toString('utf8')); }
      catch { return reject(400); }
    }
    if (reviewRoute) return review(req, res, url);
    return proxy(req, res);
  };
}

module.exports = { createLocalAdmin };
