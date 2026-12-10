/**
 * Snipy Zero IP — Dedicated Static IPv6 HTTPS CONNECT Proxy Client.
 *
 * SEBI Retail Algo Compliance:
 * - Routes ONLY broker order calls (place, modify, cancel) through the
 *   dedicated static IPv6 tunnel (`https://zeroip.snipy.in:8443`).
 * - Market data, quotes, candles, websockets, AI, and OAuth remain direct.
 * - End-to-end TLS: inner TLS handshake terminates directly at the broker host.
 * - Never logs `ZERO_IP_API_KEY`.
 */

import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { getIntegrations } from './configStore.mjs';

export const ZERO_IP_ALLOWED_HOSTS = new Set([
  'api.kite.trade',
  'api-t1.fyers.in',
  'api.upstox.com',
  'api.dhan.co',
  'trade.shoonya.com',
  'openapi.5paisa.com',
  'a3.aliceblueonline.com',
  'api.india.delta.exchange',
  'piconnect.flattrade.in',
  'authapi.flattrade.in',
  'api.groww.in',
  'api.icicidirect.com',
  'api.iiflcapital.com',
  'mis.kotaksecurities.com',
  'api.nubra.io',
  'vortex-api.rupeezy.in',
]);

export function getZeroIpConfig(overrides = null) {
  const saved = getIntegrations(false).zero_ip || {};
  const proxyUrl = String(overrides?.proxy_url ?? saved.proxy_url ?? 'https://zeroip.snipy.in:8443').trim();
  const apiKey = String(overrides?.api_key ?? saved.api_key ?? '').trim();
  const ipv6 = String(overrides?.ipv6 ?? saved.ipv6 ?? '').trim();
  const enabled = overrides?.enabled !== undefined ? Boolean(overrides.enabled) : Boolean(saved.enabled);
  const configured = Boolean(proxyUrl && apiKey && ipv6);

  return {
    enabled,
    configured,
    active: enabled && configured,
    proxy_url: proxyUrl || 'https://zeroip.snipy.in:8443',
    api_key: apiKey,
    ipv6,
  };
}

/**
 * Establish an HTTP CONNECT tunnel through an HTTPS (or HTTP) proxy with
 * Zero IP bearer authentication and dedicated IPv6 egress header.
 */
function openConnectTunnel({ proxyUrlStr, apiKey, ipv6, targetHost, targetPort, timeoutMs = 10000 }) {
  return new Promise((resolve, reject) => {
    let parsedProxy;
    try {
      parsedProxy = new URL(proxyUrlStr);
    } catch {
      reject(new Error(`Invalid Zero IP proxy URL: ${proxyUrlStr}`));
      return;
    }

    if (/[\r\n]/.test(apiKey) || /[\r\n]/.test(ipv6) || /[\r\n]/.test(targetHost)) {
      reject(new Error('Invalid characters in Zero IP proxy credentials or host.'));
      return;
    }

    const isHttpsProxy = parsedProxy.protocol === 'https:';
    const proxyHost = parsedProxy.hostname;
    const proxyPort = Number(parsedProxy.port || (isHttpsProxy ? 443 : 80));

    let settled = false;
    const fail = (err, sock) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (sock && !sock.destroyed) sock.destroy();
      reject(err);
    };

    const socket = isHttpsProxy
      ? tls.connect({
          host: proxyHost,
          port: proxyPort,
          servername: proxyHost,
          ALPNProtocols: ['http/1.1'],
        })
      : net.connect({ host: proxyHost, port: proxyPort });

    const timer = setTimeout(() => {
      fail(new Error(`Zero IP proxy CONNECT timed out after ${timeoutMs}ms`), socket);
    }, timeoutMs);

    socket.once('error', (err) => fail(new Error(`Zero IP proxy connection failed: ${err.message}`), socket));

    const connectEvent = isHttpsProxy ? 'secureConnect' : 'connect';
    socket.once(connectEvent, () => {
      const lines = [
        `CONNECT ${targetHost}:${targetPort} HTTP/1.1`,
        `Host: ${targetHost}:${targetPort}`,
        `Proxy-Authorization: Bearer ${apiKey}`,
        `X-Snipy-Proxy-IPv6: ${ipv6}`,
        'Proxy-Connection: Keep-Alive',
        '',
        '',
      ];
      socket.write(lines.join('\r\n'));

      let rawBuf = Buffer.alloc(0);
      const onData = (chunk) => {
        rawBuf = Buffer.concat([rawBuf, chunk]);
        const headerEnd = rawBuf.indexOf('\r\n\r\n');
        if (headerEnd === -1) {
          if (rawBuf.length > 16384) {
            socket.removeListener('data', onData);
            fail(new Error('Zero IP proxy returned oversized CONNECT response header.'), socket);
          }
          return;
        }

        socket.removeListener('data', onData);
        const headStr = rawBuf.subarray(0, headerEnd).toString('utf8');
        const remainder = rawBuf.subarray(headerEnd + 4);
        const statusLine = headStr.split('\r\n')[0] || '';
        const match = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})\s*(.*)$/i);
        const statusCode = match ? Number(match[1]) : 0;

        if (statusCode !== 200) {
          const hint =
            statusCode === 407
              ? 'Proxy authentication failed — verify your Zero IP API key.'
              : statusCode === 403
                ? `Proxy rejected tunnel to ${targetHost} (host allowlist or IPv6 mismatch).`
                : statusCode === 429
                  ? 'Zero IP rate limit or daily cap reached.'
                  : `Proxy CONNECT failed (${statusLine || 'unknown response'}).`;
          fail(new Error(hint), socket);
          return;
        }

        if (remainder.length > 0) {
          socket.unshift(remainder);
        }

        // Upgrade tunnel to end-to-end TLS directly to the target broker host
        const innerTls = tls.connect({
          socket,
          servername: targetHost,
          ALPNProtocols: ['http/1.1'],
        });

        innerTls.once('error', (err) => {
          fail(new Error(`Broker TLS handshake inside Zero IP tunnel failed: ${err.message}`), innerTls);
        });

        innerTls.once('secureConnect', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(innerTls);
        });
      };

      socket.on('data', onData);
    });
  });
}

function sendOverTlsSocket({ tlsSocket, targetUrl, method, headers, body, timeoutMs = 12000 }) {
  return new Promise((resolve, reject) => {
    let payloadBuf = null;
    const reqHeaders = { ...headers };

    if (body !== undefined && body !== null) {
      if (body instanceof URLSearchParams) {
        payloadBuf = Buffer.from(body.toString(), 'utf8');
        if (!reqHeaders['Content-Type'] && !reqHeaders['content-type']) {
          reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
        }
      } else if (typeof body === 'string') {
        payloadBuf = Buffer.from(body, 'utf8');
      } else if (Buffer.isBuffer(body)) {
        payloadBuf = body;
      } else {
        payloadBuf = Buffer.from(JSON.stringify(body), 'utf8');
        if (!reqHeaders['Content-Type'] && !reqHeaders['content-type']) {
          reqHeaders['Content-Type'] = 'application/json';
        }
      }
      reqHeaders['Content-Length'] = String(payloadBuf.length);
    }

    reqHeaders.Connection = 'close';

    const req = https.request(
      {
        host: targetUrl.hostname,
        port: Number(targetUrl.port || 443),
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: method || 'GET',
        headers: reqHeaders,
        agent: false,
        createConnection: () => tlsSocket,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const textBody = Buffer.concat(chunks).toString('utf8');
          const status = res.statusCode || 0;
          resolve({
            status,
            ok: status >= 200 && status < 300,
            headers: res.headers,
            text: async () => textBody,
            json: async () => {
              try {
                return JSON.parse(textBody);
              } catch {
                return { raw: textBody };
              }
            },
          });
        });
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`HTTP request via Zero IP timed out after ${timeoutMs}ms`));
    });
    req.on('error', (err) => reject(err));

    if (payloadBuf) req.write(payloadBuf);
    req.end();
  });
}

/**
 * Execute a broker order HTTP call.
 * Uses Snipy Zero IP static IPv6 tunnel when enabled & host is allowlisted;
 * otherwise executes directly via native fetch.
 */
export async function brokerOrderFetch(
  url,
  {
    method = 'GET',
    headers = {},
    body = undefined,
    timeoutMs = 12000,
    zeroIpOverrides = null,
    requireStaticIp = false,
  } = {}
) {
  const targetUrl = new URL(url);
  const cfg = getZeroIpConfig(zeroIpOverrides);

  if (requireStaticIp && !cfg.active) {
    throw new Error('Broker order blocked: configure and enable the approved Zero IP static IPv6 route first.');
  }
  if (requireStaticIp && !ZERO_IP_ALLOWED_HOSTS.has(targetUrl.hostname.toLowerCase())) {
    throw new Error(`Broker order blocked: ${targetUrl.hostname} is not on the Zero IP allowlist.`);
  }

  if (cfg.active && ZERO_IP_ALLOWED_HOSTS.has(targetUrl.hostname.toLowerCase())) {
    const tlsSocket = await openConnectTunnel({
      proxyUrlStr: cfg.proxy_url,
      apiKey: cfg.api_key,
      ipv6: cfg.ipv6,
      targetHost: targetUrl.hostname,
      targetPort: Number(targetUrl.port || 443),
      timeoutMs,
    });
    const resp = await sendOverTlsSocket({
      tlsSocket,
      targetUrl,
      method,
      headers,
      body,
      timeoutMs,
    });
    return {
      ...resp,
      via_static_ip: true,
      egress_ipv6: cfg.ipv6,
    };
  }

  // Direct fallback when Zero IP is disabled or not configured
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method,
      headers,
      body,
      signal: controller.signal,
    });
    const textBody = await resp.text();
    return {
      status: resp.status,
      ok: resp.ok,
      headers: Object.fromEntries(resp.headers.entries()),
      text: async () => textBody,
      json: async () => {
        try {
          return JSON.parse(textBody);
        } catch {
          return { raw: textBody };
        }
      },
      via_static_ip: false,
      egress_ipv6: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Execute a GET over the configured Zero IP tunnel without falling back to
 * direct egress. Used to verify the route against an operator-configured echo
 * endpoint, not for broker order traffic.
 */
export async function zeroIpProxyGet(url, { timeoutMs = 10000 } = {}) {
  const targetUrl = new URL(url);
  if (targetUrl.protocol !== 'https:' || targetUrl.username || targetUrl.password) {
    throw new Error('Zero IP egress checks require an HTTPS URL without embedded credentials.');
  }

  const cfg = getZeroIpConfig();
  if (!cfg.active) {
    throw new Error('Zero IP egress check blocked: configure and enable the approved Zero IP route first.');
  }

  const tlsSocket = await openConnectTunnel({
    proxyUrlStr: cfg.proxy_url,
    apiKey: cfg.api_key,
    ipv6: cfg.ipv6,
    targetHost: targetUrl.hostname,
    targetPort: Number(targetUrl.port || 443),
    timeoutMs,
  });
  return sendOverTlsSocket({
    tlsSocket,
    targetUrl,
    method: 'GET',
    headers: {},
    timeoutMs,
  });
}

/**
 * Test live Zero IP HTTPS CONNECT tunnel connectivity to an allowlisted broker host (`api.kite.trade`).
 */
export async function testZeroIpTunnel(overrides = null) {
  const cfg = getZeroIpConfig({ ...overrides, enabled: true });
  if (!cfg.configured) {
    return {
      ok: false,
      error: 'Enter both your Zero IP API key (zero_ip_...) and dedicated IPv6 address first.',
    };
  }

  const targetHost = String(overrides?.target_host || 'api.kite.trade').trim().toLowerCase();
  if (!ZERO_IP_ALLOWED_HOSTS.has(targetHost)) {
    return {
      ok: false,
      error: `Host "${targetHost}" is not on the Zero IP broker allowlist.`,
    };
  }

  const startedAt = Date.now();
  try {
    const resp = await brokerOrderFetch(`https://${targetHost}/`, {
      method: 'GET',
      timeoutMs: 10000,
      zeroIpOverrides: { ...cfg, enabled: true },
    });
    const latencyMs = Date.now() - startedAt;
    // Reaching api.kite.trade through the proxy (even 403/404 from Kite root) confirms the static IPv6 tunnel works end-to-end
    return {
      ok: true,
      http_status: resp.status,
      latency_ms: latencyMs,
      proxy_url: cfg.proxy_url,
      target_host: targetHost,
      egress_ipv6: cfg.ipv6,
      message: `Static IPv6 tunnel verified to ${targetHost} via ${cfg.ipv6} (${latencyMs} ms, HTTP ${resp.status}).`,
    };
  } catch (err) {
    return {
      ok: false,
      latency_ms: Date.now() - startedAt,
      proxy_url: cfg.proxy_url,
      target_host: targetHost,
      egress_ipv6: cfg.ipv6,
      error: err.message,
    };
  }
}
