import { isIP } from 'node:net';
import { zeroIpProxyGet } from './zeroIpProxy.mjs';

const CACHE_TTL_MS = 60_000;
const DEFAULT_ECHO_URL = 'https://api64.ipify.org?format=json';

let cachedObservation = null;

export function parseEgressAddress(body) {
  let value = body;
  if (typeof body === 'string') {
    try {
      value = JSON.parse(body);
    } catch {
      value = body;
    }
  }

  const candidates = typeof value === 'string'
    ? [value]
    : [value?.ip, value?.address, value?.origin, value?.query].filter((candidate) => typeof candidate === 'string');

  for (const candidate of candidates) {
    const address = candidate.trim().split(',')[0].trim();
    if (isIP(address)) {
      return address;
    }
  }
  return null;
}

export async function assertEgressFamily(expectedFamily) {
  if (expectedFamily !== 4 && expectedFamily !== 6) {
    return { ok: false, family: null, address: null };
  }

  const echoUrl = String(process.env.EGRESS_ECHO_URL || DEFAULT_ECHO_URL).trim();
  const now = Date.now();
  if (!cachedObservation || cachedObservation.echoUrl !== echoUrl || now - cachedObservation.checkedAt >= CACHE_TTL_MS) {
    let address = null;
    try {
      const response = await zeroIpProxyGet(echoUrl);
      if (!response.ok) {
        throw new Error(`Egress echo endpoint returned HTTP ${response.status}.`);
      }
      address = parseEgressAddress(await response.text());
      if (!address) {
        throw new Error('Egress echo endpoint did not return a valid IP address.');
      }
    } catch {
      address = null;
    }
    cachedObservation = {
      echoUrl,
      checkedAt: Date.now(),
      address,
      family: address ? isIP(address) : null,
    };
  }

  const { address, family } = cachedObservation;
  return { ok: family === expectedFamily, family, address };
}
