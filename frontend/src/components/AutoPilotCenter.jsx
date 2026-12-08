import React, { useState, useEffect, useCallback } from 'react';
import {
  AlertOctagon,
  Bot,
  CheckCircle2,
  FastForward,
  FlaskConical,
  Lock,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { apiFetch, formatINR, formatPct } from '../utils/indianFormat';

const STRATEGY_LABELS = {
  ORB_REGIME: '15m ORB Breakout / Breakdown (L/S)',
  VWAP_SMC_PULLBACK: 'VWAP + SMC Pullback Reclaim (L/S)',
  VWAP_BAND_REVERSION: '±1.8σ VWAP Band Mean-Reversion (L/S)',
  SQUEEZE_CLIMAX: 'Volatility Squeeze + RVOL Climax (L/S)',
};

export default function AutoPilotCenter({ onSelectSymbol }) {
  const [apState, setApState] = useState(null);
  const [capital, setCapital] = useState(30000);
  const [leverage, setLeverage] = useState(2.0);
  const [riskPct, setRiskPct] = useState(1.0);
  const [dailyLossPct, setDailyLossPct] = useState(2.0);
  const [execMode, setExecMode] = useState('live_paper');
  const [strategies, setStrategies] = useState(Object.keys(STRATEGY_LABELS));

  const [btDataset, setBtDataset] = useState('live_recent');
  const [btReport, setBtReport] = useState(null);
  const [btLoading, setBtLoading] = useState(false);
  const [actionMsg, setActionMsg] = useState('');

  const fetchStatus = useCallback(async () => {
    try {
      const res = await apiFetch('/api/autopilot/status');
      if (res.state) {
        setApState(res.state);
      }
    } catch (err) {
      console.error(err);
    }
  }, []);

  useEffect(() => {
    fetchStatus().then(() => {});
  }, [fetchStatus]);

  // Sync initial form controls once when state loads
  useEffect(() => {
    if (apState && apState.risk_profile) {
      setCapital(apState.risk_profile.capital_inr);
      setLeverage(apState.risk_profile.max_leverage);
      setRiskPct(apState.risk_profile.risk_per_trade_pct);
      setDailyLossPct(apState.risk_profile.daily_loss_limit_pct);
      setExecMode(apState.execution_mode || 'live_paper');
      if (apState.enabled_strategies) setStrategies(apState.enabled_strategies);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apState?.session_date]);

  // Poll live heartbeat every 3s while daemon is running
  useEffect(() => {
    const timer = setInterval(() => {
      fetchStatus();
    }, apState?.running ? 2200 : 6000);
    return () => clearInterval(timer);
  }, [apState?.running, fetchStatus]);

  const applyConfig = async (newMode = execMode, newStrats = strategies) => {
    try {
      const res = await apiFetch('/api/autopilot/config', {
        method: 'POST',
        body: JSON.stringify({
          execution_mode: newMode,
          enabled_strategies: newStrats,
          risk_profile: {
            capital_inr: Number(capital),
            max_leverage: Number(leverage),
            risk_per_trade_pct: Number(riskPct),
            daily_loss_limit_pct: Number(dailyLossPct),
          },
        }),
      });
      setApState(res.state);
      setActionMsg('Risk profile & strategy router updated.');
    } catch (err) {
      setActionMsg(`Error: ${err.message}`);
    }
  };

  const handleStart = async () => {
    setActionMsg('');
    await applyConfig();
    try {
      const res = await apiFetch('/api/autopilot/start', {
        method: 'POST',
        body: JSON.stringify({ execution_mode: execMode }),
      });
      if (!res.ok) {
        setActionMsg(`⚠️ ${res.error}`);
      } else {
        setApState(res.state);
        setActionMsg(`Auto-Pilot active in ${execMode.toUpperCase()} mode.`);
      }
    } catch (err) {
      setActionMsg(`Start failed: ${err.message}`);
    }
  };

  const handleStop = async () => {
    const res = await apiFetch('/api/autopilot/stop', { method: 'POST' });
    setApState(res.state);
    setActionMsg('Auto-Pilot paused.');
  };

  const handleStep = async () => {
    await applyConfig();
    const res = await apiFetch('/api/autopilot/step', { method: 'POST' });
    setApState(res.state);
  };

  const handlePanic = async () => {
    const res = await apiFetch('/api/autopilot/panic', { method: 'POST' });
    setApState(res.state);
    setActionMsg('🚨 KILL-SWITCH ENGAGED: All positions flattened & engine locked.');
  };

  const handleResetDay = async () => {
    const res = await apiFetch('/api/autopilot/reset-day', { method: 'POST' });
    setApState(res.state);
    setActionMsg('Daily counters & Kill-Switch unlocked.');
  };

  const toggleStrategy = (key) => {
    const next = strategies.includes(key)
      ? strategies.filter((s) => s !== key)
      : [...strategies, key];
    if (next.length > 0) {
      setStrategies(next);
    }
  };

  const runBacktest = async () => {
    setBtLoading(true);
    try {
      const res = await apiFetch('/api/backtest/run', {
        method: 'POST',
        body: JSON.stringify({
          dataset: btDataset,
          capital_inr: Number(capital),
          max_leverage: Number(leverage),
          risk_per_trade_pct: Number(riskPct),
          daily_loss_limit_pct: Number(dailyLossPct),
          enabled_strategies: strategies,
        }),
      });
      setBtReport(res.report);
    } catch (err) {
      setActionMsg(`Backtest error: ${err.message}`);
    } finally {
      setBtLoading(false);
    }
  };

  const dstate = apState?.day_state || {};
  const comp = apState?.computed || {};
  const regime = apState?.regime || {};
  const openList = comp.open_positions_list || [];
  const netDayPnl = comp.net_day_pnl_inr || 0;
  const maxDayLoss = comp.max_daily_loss_inr || 600;

  return (
    <div className="autopilot-page">
      {/* TOP CONTROL & RISK CIRCUIT BREAKER STRIP */}
      <div className="ap-header-card panel">
        <div className="ap-title-row">
          <div className="ap-title-left">
            <Bot size={20} className="icon-cyan" />
            <div>
              <h3>Autonomous Multi-Strategy Execution &amp; Risk Engine (Long + Short MIS)</h3>
              <p className="sub-txt">
                Heartbeat: <strong>{apState?.last_heartbeat_ist || 'Idle'}</strong> •{' '}
                Regime: <strong className="txt-cyan">{regime.regime || 'READY'}</strong> ({regime.summary}) •{' '}
                Order Egress:{' '}
                {apState?.static_ip?.active ? (
                  <strong className="txt-emerald">Static IPv6 ({apState.static_ip.ipv6})</strong>
                ) : (
                  <strong>Direct (Configure Zero IP in Settings)</strong>
                )}
              </p>
            </div>
          </div>

          <div className="ap-controls-bar">
            <select
              className="ap-mode-select"
              value={execMode}
              onChange={(e) => setExecMode(e.target.value)}
            >
              <option value="live_paper">🟢 LIVE NSE PAPER AUTO-PILOT (Real Market, Zero Risk)</option>
              <option value="kite_live">⚡ ZERODHA KITE LIVE AUTO-PILOT (Real MIS Orders + Exchange SL)</option>
              <option value="replay_sim">⏩ ACCELERATED DAY SIMULATOR (Oct 19 Full NIFTY50 Session)</option>
            </select>

            {!apState?.running ? (
              <button className="primary-btn" onClick={handleStart}>
                <Play size={13} /> START AUTO-PILOT
              </button>
            ) : (
              <button className="secondary-btn" onClick={handleStop}>
                <Pause size={13} /> PAUSE LOOP
              </button>
            )}

            <button className="secondary-btn" onClick={handleStep} title="Execute 1 immediate scan & trailing cycle">
              <FastForward size={13} /> STEP
            </button>

            <button className="secondary-btn" onClick={handleResetDay} title="Reset daily trade counter & unlock kill-switch">
              <RotateCcw size={13} /> RESET DAY
            </button>

            <button className="panic-btn" onClick={handlePanic}>
              <AlertOctagon size={14} /> PANIC FLATTEN &amp; LOCK
            </button>
          </div>
        </div>

        {actionMsg && <div className="ap-banner-msg">{actionMsg}</div>}

        {/* KPI RISK METERS */}
        <div className="ap-kpi-strip">
          <div className="ap-kpi">
            <span className="lbl">Account Capital / Buying Power</span>
            <span className="val">{formatINR(capital, 0)} <small>({leverage}x = {formatINR(capital * leverage, 0)})</small></span>
          </div>
          <div className="ap-kpi">
            <span className="lbl">Today Net P&amp;L (After STT/GST)</span>
            <span className={`val ${netDayPnl >= 0 ? 'txt-emerald' : 'txt-rose'}`}>
              {netDayPnl >= 0 ? '+' : ''}{formatINR(netDayPnl)}
            </span>
          </div>
          <div className="ap-kpi">
            <span className="lbl">Daily Loss Circuit Breaker</span>
            <span className={`val ${dstate.kill_switch_triggered ? 'txt-rose' : 'txt-amber'}`}>
              {dstate.kill_switch_triggered ? '🔒 LOCKED' : `-${formatINR(maxDayLoss, 0)} Max`}
            </span>
          </div>
          <div className="ap-kpi">
            <span className="lbl">Max Risk / Trade (incl. Fees)</span>
            <span className="val">{formatINR(comp.max_trade_risk_inr || (capital * riskPct) / 100, 0)}</span>
          </div>
          <div className="ap-kpi">
            <span className="lbl">Trades Today (W / L)</span>
            <span className="val">
              {dstate.trades_taken || 0} / {apState?.risk_profile?.max_trades_per_day || 3}{' '}
              <small>({dstate.wins || 0}W - {dstate.losses || 0}L)</small>
            </span>
          </div>
          <div className="ap-kpi">
            <span className="lbl">Zerodha Charges Paid</span>
            <span className="val">{formatINR(dstate.total_charges_inr || 0)}</span>
          </div>
        </div>
      </div>

      {/* 3-COLUMN ENGINE BODY */}
      <div className="ap-body-grid">
        {/* COL 1: <₹50k RISK RAILS & MULTI-STRATEGY ROUTER */}
        <section className="panel ap-col">
          <div className="card-head">
            <div className="head-title"><ShieldCheck size={15} className="icon-emerald" /> &lt;₹50k Risk Rails &amp; Strategy Ensemble</div>
          </div>

          <div className="ap-form-grid">
            <div>
              <label>Capital (₹)</label>
              <input type="number" value={capital} onChange={(e) => setCapital(e.target.value)} />
            </div>
            <div>
              <label>MIS Leverage (1x–2x)</label>
              <select value={leverage} onChange={(e) => setLeverage(e.target.value)}>
                <option value="1">1.0x (Cash Only)</option>
                <option value="1.5">1.5x Conservative</option>
                <option value="2">2.0x Balanced MIS</option>
                <option value="2.5">2.5x Max Cap</option>
              </select>
            </div>
            <div>
              <label>Risk / Trade (%)</label>
              <input type="number" step="0.25" value={riskPct} onChange={(e) => setRiskPct(e.target.value)} />
            </div>
            <div>
              <label>Daily Kill-Switch (%)</label>
              <input type="number" step="0.25" value={dailyLossPct} onChange={(e) => setDailyLossPct(e.target.value)} />
            </div>
          </div>

          <div className="strat-checklist">
            <label className="sec-lbl">Active Long &amp; Short Sub-Strategies (Auto-Routed by Market Regime):</label>
            {Object.entries(STRATEGY_LABELS).map(([key, label]) => (
              <label key={key} className="strat-toggle">
                <input
                  type="checkbox"
                  checked={strategies.includes(key)}
                  onChange={() => toggleStrategy(key)}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>

          <button className="secondary-btn full-w" onClick={() => applyConfig()}>
            Apply Risk &amp; Strategy Rules
          </button>

          <div className="protection-notes">
            <div>✓ <strong>+1.0R Auto-Breakeven:</strong> Moves Kite SL to Entry + Charges automatically</div>
            <div>✓ <strong>+1.5R Dynamic Trail:</strong> Locks profit 0.85R behind peak excursion</div>
            <div>✓ <strong>15:00 IST CAS Flatten:</strong> Saves Zerodha&apos;s ₹59 auto-squareoff penalty</div>
            <div>✓ <strong>2-Loss Shield:</strong> Halves position size after 2 consecutive stop-outs</div>
          </div>
        </section>

        {/* COL 2: LIVE MANAGED POSITIONS, SIGNALS & EXECUTION AUDIT LOG */}
        <section className="panel ap-col">
          <div className="card-head">
            <div className="head-title"><Zap size={15} className="icon-amber" /> Active Managed Trades &amp; Live Audit</div>
          </div>

          <div className="sub-box-title">Open MIS Positions ({openList.length})</div>
          {openList.length === 0 ? (
            <div className="hint-txt" style={{ marginBottom: 10 }}>
              No active positions right now. Start Auto-Pilot (or click STEP in Simulator mode) to scan &amp; manage trades.
            </div>
          ) : (
            openList.map((p) => (
              <div key={p.symbol} className="managed-pos-card" onClick={() => onSelectSymbol?.(p.symbol)}>
                <div className="mp-top">
                  <span>
                    <strong className={p.side === 'LONG' ? 'txt-emerald' : 'txt-rose'}>{p.side}</strong>{' '}
                    <strong>{p.symbol}</strong> ×{p.qty} <small className="meta-chip">{p.strategy}</small>
                  </span>
                  <strong className={(p.unrealized_pnl_inr || 0) >= 0 ? 'txt-emerald' : 'txt-rose'}>
                    {(p.unrealized_pnl_inr || 0) >= 0 ? '+' : ''}{formatINR(p.unrealized_pnl_inr)}
                  </strong>
                </div>
                <div className="mp-bot">
                  <span>Ent {formatINR(p.entry)} • LTP {formatINR(p.last_price)}</span>
                  <span className="txt-amber">
                    {p.be_locked && <Lock size={11} />} SL {formatINR(p.current_stop)}
                  </span>
                  <span className="txt-emerald">TGT {formatINR(p.target)}</span>
                </div>
              </div>
            ))
          )}

          {apState?.closed_trades?.length > 0 && (
            <>
              <div className="sub-box-title">Today&apos;s Closed Trades ({apState.closed_trades.length})</div>
              <div className="closed-mini-list">
                {apState.closed_trades.slice(0, 6).map((t, i) => (
                  <div key={i} className="closed-row">
                    <span>
                      <strong className={t.side === 'LONG' ? 'txt-emerald' : 'txt-rose'}>{t.side[0]}</strong>{' '}
                      {t.symbol} ×{t.qty} ({t.reason})
                    </span>
                    <strong className={t.net_pnl_inr >= 0 ? 'txt-emerald' : 'txt-rose'}>
                      {t.net_pnl_inr >= 0 ? '+' : ''}{formatINR(t.net_pnl_inr)}
                    </strong>
                  </div>
                ))}
              </div>
            </>
          )}

          <div className="sub-box-title">Autonomous Decision &amp; Risk Log</div>
          <div className="audit-log-scroll">
            {(apState?.audit_log || []).map((log, idx) => (
              <div key={idx} className={`audit-line lvl-${log.level?.toLowerCase()}`}>
                <span className="a-time">[{log.time}]</span> <strong>{log.level}:</strong> {log.message}
              </div>
            ))}
            {(!apState?.audit_log || apState.audit_log.length === 0) && (
              <div className="hint-txt">Engine log ready.</div>
            )}
          </div>
        </section>

        {/* COL 3: WALK-FORWARD MULTI-STRATEGY BACKTESTER & EXPECTANCY GATE */}
        <section className="panel ap-col">
          <div className="card-head">
            <div className="head-title"><FlaskConical size={15} className="icon-cyan" /> Walk-Forward Backtester (Net of Charges)</div>
          </div>

          <div className="bt-controls">
            <select value={btDataset} onChange={(e) => setBtDataset(e.target.value)}>
              <option value="live_recent">Live Recent NSE 5m Sessions (12 Liquid NIFTY50)</option>
              <option value="reliance_60d">60-Session Historical Archive (RELIANCE 5m)</option>
              <option value="nifty50_oct19">24-Stock NIFTY 50 Intraday Basket (2026-10-19)</option>
            </select>
            <button className="primary-btn" onClick={runBacktest} disabled={btLoading}>
              {btLoading ? 'Simulating...' : 'Run Backtest'}
            </button>
          </div>

          {!btReport ? (
            <div className="empty-box">
              Click <strong>Run Backtest</strong> to verify exact Net Expectancy, Profit Factor, Long vs Short PnL, and Zerodha fee drag on your {formatINR(capital, 0)} capital before going live.
            </div>
          ) : (
            <div className="bt-results">
              <div className={`risk-box ${btReport.expectancy_gate_passed ? 'pass' : 'block'}`}>
                <div className="risk-verdict-line">
                  <CheckCircle2 size={14} />
                  <strong>
                    Expectancy Gate: {btReport.expectancy_gate_passed ? 'POSITIVE EDGE VERIFIED' : 'NEGATIVE / THIN EDGE — TUNE FILTERS'}
                  </strong>
                </div>
                <div className="risk-warn">
                  {btReport.sessions_tested} session(s) • {btReport.total_trades} trades • Win Rate {btReport.win_rate_pct}% • PF {btReport.profit_factor} • Avg {btReport.avg_net_r >= 0 ? '+' : ''}{btReport.avg_net_r}R net
                </div>
              </div>

              <div className="stat-mini-grid">
                <div className={`stat-card ${btReport.net_pnl_inr >= 0 ? 'emerald' : 'rose'}`}>
                  <span className="lbl">Net Profit (After STT/GST)</span>
                  <span className="val">{btReport.net_pnl_inr >= 0 ? '+' : ''}{formatINR(btReport.net_pnl_inr)}</span>
                  <span className="sub">{formatPct(btReport.net_return_pct)} on {formatINR(btReport.starting_capital_inr, 0)}</span>
                </div>
                <div className="stat-card neutral">
                  <span className="lbl">Gross PnL vs Zerodha Fees</span>
                  <span className="val">{formatINR(btReport.gross_pnl_inr)}</span>
                  <span className="sub">Charges: -{formatINR(btReport.total_charges_inr)} | MaxDD: {formatINR(btReport.max_drawdown_inr)}</span>
                </div>
                <div className="stat-card emerald">
                  <span className="lbl">Long Trades ({btReport.long_count})</span>
                  <span className="val">{formatINR(btReport.long_net_pnl_inr)}</span>
                </div>
                <div className="stat-card amber">
                  <span className="lbl">Short Trades ({btReport.short_count})</span>
                  <span className="val">{formatINR(btReport.short_net_pnl_inr)}</span>
                </div>
              </div>

              <div className="sub-box-title" style={{ marginTop: 8 }}>Strategy Attribution (Net of Fees)</div>
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>Strategy</th>
                    <th>Trades</th>
                    <th>Wins</th>
                    <th>Net PnL</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(btReport.by_strategy || {}).map(([st, row]) => (
                    <tr key={st}>
                      <td>{st.replace('_REGIME', '').replace('_PULLBACK', '')}</td>
                      <td>{row.trades}</td>
                      <td>{row.wins}</td>
                      <td className={row.net_pnl >= 0 ? 'txt-emerald' : 'txt-rose'}>
                        {row.net_pnl >= 0 ? '+' : ''}{formatINR(row.net_pnl)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
