import React from 'react';
import { formatINR } from '../utils/indianFormat';

/**
 * Interactive SVG Monte Carlo Fan Chart for `india-timemachine`.
 * Renders P5-P95 and P25-P75 probability cones + Median trajectory + Entry/Stop/Target lines
 * plus 60-day historical backtest & Gross vs Net-of-Charges R expectancy.
 */
export default function TimeMachineFan({ tm, plan }) {
  if (!tm || !tm.mc || !tm.mc.bands || tm.mc.bands.length < 2) {
    return (
      <div className="empty-box">
        Click <strong>Build Trade Plan &amp; Run Time Machine</strong> on the right ticket panel to simulate 5,000+ intraday paths and 60-day setup history net of Zerodha charges.
      </div>
    );
  }

  const { mc, history } = tm;
  const bands = mc.bands; // [[p5, p25, p50, p75, p95], ...]
  const times = mc.band_times || [];
  const p = tm.plan || plan || {};

  const width = 680;
  const height = 200;
  const padL = 58;
  const padR = 56;
  const padT = 14;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const allVals = [
    ...bands.flatMap((b) => [b[0], b[4]]),
    p.entry,
    p.stop,
    p.target,
  ].filter((v) => typeof v === 'number' && !Number.isNaN(v));

  const rawMin = Math.min(...allVals);
  const rawMax = Math.max(...allVals);
  const margin = (rawMax - rawMin) * 0.08 || 1;
  const minP = rawMin - margin;
  const maxP = rawMax + margin;

  const xOf = (i) => padL + (i / Math.max(1, bands.length - 1)) * plotW;
  const yOf = (price) => padT + ((maxP - price) / (maxP - minP)) * plotH;

  const poly90 = [
    ...bands.map((b, i) => `${xOf(i).toFixed(1)},${yOf(b[4]).toFixed(1)}`),
    ...[...bands].reverse().map((b, idx) => {
      const i = bands.length - 1 - idx;
      return `${xOf(i).toFixed(1)},${yOf(b[0]).toFixed(1)}`;
    }),
  ].join(' ');

  const poly50 = [
    ...bands.map((b, i) => `${xOf(i).toFixed(1)},${yOf(b[3]).toFixed(1)}`),
    ...[...bands].reverse().map((b, idx) => {
      const i = bands.length - 1 - idx;
      return `${xOf(i).toFixed(1)},${yOf(b[1]).toFixed(1)}`;
    }),
  ].join(' ');

  const medianLine = bands.map((b, i) => `${xOf(i).toFixed(1)},${yOf(b[2]).toFixed(1)}`).join(' ');

  return (
    <div className="tm-grid">
      <div className="tm-fan-wrap">
        <div className="tm-fan-header">
          <span>
            <strong>{p.symbol}</strong> Monte Carlo Cone ({mc.replays?.toLocaleString()} replays to {p.flat_by || '15:00'} IST)
          </span>
          <span className="tm-legend">
            <i className="swatch s90" /> 90% Cone &nbsp;
            <i className="swatch s50" /> 50% Cone &nbsp;
            <i className="swatch smed" /> Median
          </span>
        </div>
        <svg viewBox={`0 0 ${width} ${height}`} className="tm-svg">
          <polygon points={poly90} fill="rgba(56, 189, 248, 0.10)" />
          <polygon points={poly50} fill="rgba(56, 189, 248, 0.24)" />
          <polyline fill="none" stroke="#38bdf8" strokeWidth="2" points={medianLine} />

          {p.target && (
            <g>
              <line x1={padL} x2={width - padR} y1={yOf(p.target)} y2={yOf(p.target)} stroke="#10b981" strokeDasharray="4 3" strokeWidth="1.5" />
              <text x={width - padR + 4} y={yOf(p.target) + 3} fill="#10b981" fontSize="10">TGT {p.target}</text>
            </g>
          )}
          {p.entry && (
            <g>
              <line x1={padL} x2={width - padR} y1={yOf(p.entry)} y2={yOf(p.entry)} stroke="#94a3b8" strokeDasharray="2 3" strokeWidth="1" />
              <text x={4} y={yOf(p.entry) + 3} fill="#cbd5e1" fontSize="10">ENT {p.entry}</text>
            </g>
          )}
          {p.stop && (
            <g>
              <line x1={padL} x2={width - padR} y1={yOf(p.stop)} y2={yOf(p.stop)} stroke="#f43f5e" strokeDasharray="4 3" strokeWidth="1.5" />
              <text x={width - padR + 4} y={yOf(p.stop) + 3} fill="#f43f5e" fontSize="10">SL {p.stop}</text>
            </g>
          )}

          {[0, Math.floor(times.length / 2), times.length - 1]
            .filter((idx, pos, arr) => idx >= 0 && arr.indexOf(idx) === pos)
            .map((idx) => (
              <text key={idx} x={xOf(idx)} y={height - 6} fill="#64748b" fontSize="10" textAnchor="middle">
                {times[idx]}
              </text>
            ))}
        </svg>
      </div>

      <div className="tm-stats-col">
        <div className="stat-mini-grid">
          <div className="stat-card emerald">
            <span className="lbl">Target Hit First</span>
            <span className="val">{(mc.p_target * 100).toFixed(1)}%</span>
          </div>
          <div className="stat-card rose">
            <span className="lbl">Stop Hit First</span>
            <span className="val">{(mc.p_stop * 100).toFixed(1)}%</span>
          </div>
          <div className="stat-card neutral">
            <span className="lbl">Flat at {p.flat_by || '15:00'}</span>
            <span className="val">{(mc.p_neither * 100).toFixed(1)}%</span>
          </div>
          <div className={`stat-card ${mc.avg_R_net >= 0 ? 'emerald' : 'amber'}`}>
            <span className="lbl">Net Expectancy (After STT/GST)</span>
            <span className="val">{mc.avg_R_net >= 0 ? '+' : ''}{mc.avg_R_net?.toFixed(3)}R</span>
            <span className="sub">Gross: {mc.avg_R >= 0 ? '+' : ''}{mc.avg_R?.toFixed(3)}R ({formatINR(mc.charges_round_trip)} charges)</span>
          </div>
        </div>

        {history && history.triggered > 0 && (
          <div className="tm-history-box">
            <strong>60-Session Historical Backtest:</strong> Fired <strong>{history.triggered}</strong> times across {history.sessions} real sessions →{' '}
            <span className="txt-emerald">{history.target} Target</span>,{' '}
            <span className="txt-rose">{history.stop} Stop</span>,{' '}
            <span>{history.close} Time-Exit</span> (Net Avg: <strong>{history.avg_R_net >= 0 ? '+' : ''}{history.avg_R_net?.toFixed(3)}R</strong>).
          </div>
        )}
        {tm.verdict && <div className="tm-verdict">{tm.verdict}</div>}
      </div>
    </div>
  );
}
