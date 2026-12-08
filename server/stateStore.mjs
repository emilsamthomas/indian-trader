import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const TRADER_DIR = path.resolve(process.env.TRADER_DATA_DIR || path.join(ROOT_DIR, 'trader-in'));
const STATE_DIR = path.join(TRADER_DIR, 'state');
const STATE_FILE = path.join(STATE_DIR, 'autopilot_state.json');

fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
const database = new DatabaseSync(path.join(STATE_DIR, 'trading.sqlite'));
database.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS audit_events (
    id INTEGER PRIMARY KEY,
    timestamp TEXT NOT NULL,
    level TEXT NOT NULL,
    message TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS order_attempts (
    id INTEGER PRIMARY KEY,
    client_order_id TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    status TEXT NOT NULL,
    details TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS closed_trades (
    id INTEGER PRIMARY KEY,
    trade_date TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    details TEXT NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS audit_events_no_update
    BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS audit_events_no_delete
    BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS order_attempts_no_update
    BEFORE UPDATE ON order_attempts BEGIN SELECT RAISE(ABORT, 'order_attempts is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS order_attempts_no_delete
    BEFORE DELETE ON order_attempts BEGIN SELECT RAISE(ABORT, 'order_attempts is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS closed_trades_no_update
    BEFORE UPDATE ON closed_trades BEGIN SELECT RAISE(ABORT, 'closed_trades is append-only'); END;
  CREATE TRIGGER IF NOT EXISTS closed_trades_no_delete
    BEFORE DELETE ON closed_trades BEGIN SELECT RAISE(ABORT, 'closed_trades is append-only'); END;
`);

export function loadDaemonState(defaultState) {
  try {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return {
      ...defaultState,
      ...saved,
      running: false,
      day_state: { ...defaultState.day_state, ...saved.day_state },
    };
  } catch (error) {
    if (error.code === 'ENOENT') return defaultState;
    throw new Error(`Could not load persisted auto-pilot state: ${error.message}`);
  }
}

export function saveDaemonState(state) {
  const tmpFile = `${STATE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmpFile, STATE_FILE);
}

export function appendAuditEvent({ timestamp, level, message }) {
  database.prepare(
    'INSERT INTO audit_events (timestamp, level, message) VALUES (?, ?, ?)'
  ).run(timestamp, level, message);
}

export function appendOrderAttempt({ clientOrderId, timestamp, status, details }) {
  database.prepare(
    'INSERT INTO order_attempts (client_order_id, timestamp, status, details) VALUES (?, ?, ?, ?)'
  ).run(clientOrderId, timestamp, status, JSON.stringify(details));
}

export function appendClosedTrade({ tradeDate, timestamp, details }) {
  database.prepare(
    'INSERT INTO closed_trades (trade_date, timestamp, details) VALUES (?, ?, ?)'
  ).run(tradeDate, timestamp, JSON.stringify(details));
}

export function getClosedTrades(tradeDate = null) {
  const rows = tradeDate
    ? database.prepare('SELECT details FROM closed_trades WHERE trade_date = ? ORDER BY id DESC').all(tradeDate)
    : database.prepare('SELECT details FROM closed_trades ORDER BY id DESC').all();
  return rows.map(({ details }) => JSON.parse(details));
}
