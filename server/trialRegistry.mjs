import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function trialsFilePath() {
  const traderDir = path.resolve(process.env.TRADER_DATA_DIR || path.join(ROOT_DIR, 'trader-in'));
  return path.join(traderDir, 'state', 'trials.json');
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function readHashes(filePath) {
  try {
    const hashes = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(hashes) || hashes.some((hash) => typeof hash !== 'string')) {
      throw new Error('trader-in/state/trials.json must contain an array of SHA-256 hashes.');
    }
    return hashes;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export function recordTrial(params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new TypeError('Trial parameters must be an object.');
  }
  const filePath = trialsFilePath();
  const hashes = readHashes(filePath);
  const hash = createHash('sha256').update(stableStringify(params)).digest('hex');
  if (!hashes.includes(hash)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify([...hashes, hash], null, 2)}\n`);
    hashes.push(hash);
  }
  return hashes.length;
}

export function countTrials() {
  return readHashes(trialsFilePath()).length;
}
