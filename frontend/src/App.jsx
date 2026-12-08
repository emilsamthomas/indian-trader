import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Activity,
  Bot,
  Brain,
  Clock,
  Compass,
  FileText,
  Flame,
  Play,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Shield,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  CheckCircle2,
  XCircle,
  Layers,
} from 'lucide-react';
import FixedScaleChart from './components/FixedScaleChart';
import TimeMachineFan from './components/TimeMachineFan';
import SettingsModal from './components/SettingsModal';
import AutoPilotCenter from './components/AutoPilotCenter';
import { apiFetch, formatINR, formatPct } from './utils/indianFormat';

const REPLAY_TIMES = [
  '2026-10-19 09:30',
  '2026-10-19 09:50',
  '2026-10-19 10:15',
  '2026-10-19 11:30',
  '2026-10-19 13:30',
  '2026-10-19 15:00',
];

export default function App() {
  const [activeWorkspace, setActiveWorkspace] = useState('autopilot'); // 'autopilot' | 'terminal'
  const [mode, setMode] = useState('live'); // 'replay' | 'live'
  const [replayClock, setReplayClock] = useState('2026-10-19 10:15');
  const [symbol, setSymbol] = useState('RELIANCE');
  const [searchInput, setSearchInput] = useState('');
  const [interval, setIntervalTf] = useState('5m');
  const [scaleMode, setScaleMode] = useState('smart');

  const [leftTab, setLeftTab] = useState('orb'); // 'orb' | 'premarket' | 'positions'
  const [bottomTab, setBottomTab] = useState('timemachine'); // 'timemachine' | 'premarket' | 'intel'

  // Server state
  const [statusData, setStatusData] = useState(null);
  const [orbScan, setOrbScan] = useState({ hits: [] });
  const [premarket, setPremarket] = useState({ macro_cues: [], sector_mapping: [], shortlist: [] });
  const [chartState, setChartState] = useState(null);
  const [tradePlan, setTradePlan] = useState(null);
  const [intel, setIntel] = useState(null);

  // Order planner controls
  const [stopRule, setStopRule] = useState('or-mid');
  const [targetRule, setTargetRule] = useState('2R');
  const [showKiteJson, setShowKiteJson] = useState(false);

  // Loading & feedback states
  const [loadingChart, setLoadingChart] = useState(false);
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [loadingAi, setLoadingAi] = useState(false);
  const [execFeedback, setExecFeedback] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);

  const loadWorkspaceOverview = useCallback(async () => {
    try {
      const q = `mode=${mode}&replay_clock=${encodeURIComponent(replayClock)}`;
      const [st, orb, pm] = await Promise.all([
        apiFetch(`/api/status?${q}`),
        apiFetch(`/api/scanner/orb?${q}`),
        apiFetch(`/api/premarket?${q}`),
      ]);
      setStatusData(st);
      setOrbScan(orb);
      setPremarket(pm);
    } catch (err) {
      console.error('Workspace load error:', err);
    }
  }, [mode, replayClock]);

  const loadSymbolSuite = useCallback(
    async (targetSym, askGemini = false) => {
      setLoadingChart(true);
      setExecFeedback('');
      try {
        const q = `interval=${interval}&mode=${mode}&replay_clock=${encodeURIComponent(replayClock)}&ask_llm=${askGemini}`;
        const ch = await apiFetch(`/api/chart/${encodeURIComponent(targetSym)}?${q}`);
        setChartState(ch);

        // Automatically compute the India Day Trader Exit + Time Machine + Rupee Sizer + Risk Gatekeeper
        const snap = ch.snapshot || {};
        const lv = snap.levels || {};
        setLoadingPlan(true);
        const planRes = await apiFetch('/api/trade/plan', {
          method: 'POST',
          body: JSON.stringify({
            symbol: targetSym,
            entry_price: snap.last_price,
            stop_rule: stopRule,
            target_rule: targetRule,
            or_high: lv.or_high,
            or_low: lv.or_low,
            prev_close: snap.prev_close,
            mode,
            replay_clock: replayClock,
            run_timemachine: true,
          }),
        });
        setTradePlan(planRes);

        // Fetch NSE Corporate Announcements + XBRL Financials + SEBI Insider Deals asynchronously
        apiFetch(`/api/intel/${encodeURIComponent(targetSym)}?mode=${mode}`)
          .then(setIntel)
          .catch(() => {});
      } catch (err) {
        console.error('Symbol load error:', err);
      } finally {
        setLoadingChart(false);
        setLoadingPlan(false);
      }
    },
    [interval, mode, replayClock, stopRule, targetRule]
  );

  useEffect(() => {
    loadWorkspaceOverview();
  }, [loadWorkspaceOverview]);

  useEffect(() => {
    loadSymbolSuite(symbol, false);
  }, [symbol, loadSymbolSuite]);

  const handleAskGemini = async () => {
    setLoadingAi(true);
    try {
      const q = `interval=${interval}&mode=${mode}&replay_clock=${encodeURIComponent(replayClock)}&ask_llm=true`;
      const ch = await apiFetch(`/api/chart/${encodeURIComponent(symbol)}?${q}`);
      setChartState(ch);
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingAi(false);
    }
  };

  const handleRebuildPlan = async () => {
    if (!chartState?.snapshot) return;
    setLoadingPlan(true);
    try {
      const snap = chartState.snapshot;
      const lv = snap.levels || {};
      const planRes = await apiFetch('/api/trade/plan', {
        method: 'POST',
        body: JSON.stringify({
          symbol,
          entry_price: snap.last_price,
          stop_rule: stopRule,
          target_rule: targetRule,
          or_high: lv.or_high,
          or_low: lv.or_low,
          prev_close: snap.prev_close,
          mode,
          replay_clock: replayClock,
          run_timemachine: true,
        }),
      });
      setTradePlan(planRes);
    } catch (err) {
      setExecFeedback(`Plan error: ${err.message}`);
    } finally {
      setLoadingPlan(false);
    }
  };

  const handleExecuteOrder = async (routeLiveKite = false) => {
    const orderObj = tradePlan?.sizing?.orders?.[0];
    if (!orderObj) return;
    try {
      const res = await apiFetch('/api/trade/execute', {
        method: 'POST',
        body: JSON.stringify({
          index: 1,
          confirmation: 'yes',
          fill_price: chartState?.snapshot?.last_price,
          route_live_kite: routeLiveKite,
          kite_ticket: orderObj,
          mode,
          replay_clock: replayClock,
        }),
      });
      if (res.ok) {
        setExecFeedback(res.message || 'Order filled in portfolio!');
        if (res.portfolio) {
          setStatusData((prev) => ({ ...prev, portfolio: res.portfolio }));
        }
      } else {
        setExecFeedback(`Execution blocked: ${res.error || res.message}`);
      }
    } catch (err) {
      setExecFeedback(`Error: ${err.message}`);
    }
  };

  const handleFlatten = async (symToFlat) => {
    const price = symToFlat === symbol && chartState?.snapshot?.last_price
      ? chartState.snapshot.last_price
      : tradePlan?.plan?.entry || 1000;
    try {
      const res = await apiFetch('/api/trade/flatten', {
        method: 'POST',
        body: JSON.stringify({
          symbol: symToFlat,
          exit_price: price,
          mode,
          replay_clock: replayClock,
        }),
      });
      if (res.ok && res.portfolio) {
        setStatusData((prev) => ({ ...prev, portfolio: res.portfolio }));
        setExecFeedback(res.message || `Flattened ${symToFlat}`);
      }
    } catch (err) {
      setExecFeedback(err.message);
    }
  };

  const portfolio = statusData?.portfolio || { cash: 50000, positions: [] };
  const positions = portfolio.positions || [];

  const activeOpenPosition = useMemo(() => {
    const matching = positions.filter(
      (p) => String(p.ticker || p.symbol || '').toUpperCase() === symbol.toUpperCase()
    );
    if (!matching.length) return null;
    const qty = matching.reduce((acc, r) => acc + Number(r.shares || r.qty || 0), 0);
    if (qty <= 0) return null;
    const avgPrice = Number(matching[0].avg_cost || matching[0].price || chartState?.snapshot?.last_price || 0);
    return { qty, avgPrice };
  }, [positions, symbol, chartState]);

  const snap = chartState?.snapshot || {};
  const planObj = tradePlan?.plan;
  const sizingObj = tradePlan?.sizing?.sizing;
  const orderProposal = tradePlan?.sizing?.orders?.[0];
  const riskResult = tradePlan?.risk?.results?.[0];
  const isPaper = statusData?.trading_config?.paper !== false;

  const submitSearch = (e) => {
    e.preventDefault();
    const clean = searchInput.trim().toUpperCase();
    if (clean) {
      setSymbol(clean);
      setSearchInput('');
    }
  };

  return (
    <div className="terminal-app">
      {/* TOP COMMAND HEADER */}
      <header className="topbar">
        <div className="brand-block">
          <div className="brand-logo"><Flame size={18} /></div>
          <div>
            <div className="brand-title">THANVISH <span className="brand-sub">NSE QUANT TERMINAL</span></div>
            <div className="brand-meta">
              Pre-Market Funnel • Fixed-Scale Anti-FOMO • SMC AI • India-Day-Trader Engine
            </div>
          </div>
        </div>

        {/* Mode & Session Scrubber */}
        <div className="mode-bar">
          <button
            className={`mode-btn ${activeWorkspace === 'autopilot' ? 'active-live' : ''}`}
            onClick={() => setActiveWorkspace('autopilot')}
          >
            <Bot size={13} /> ⚡ AUTO-PILOT ENGINE
          </button>
          <button
            className={`mode-btn ${activeWorkspace === 'terminal' ? 'active-replay' : ''}`}
            onClick={() => setActiveWorkspace('terminal')}
          >
            <Activity size={13} /> 📊 CHART TERMINAL
          </button>

          <span className="bar-sep" />

          <button
            className={`mode-btn ${mode === 'live' ? 'active-live' : ''}`}
            onClick={() => setMode('live')}
            title="Connect live Yahoo Finance / Fyers v3 / Zerodha Kite feed"
          >
            <Radio size={13} /> LIVE NSE
          </button>
          <button
            className={`mode-btn ${mode === 'replay' ? 'active-replay' : ''}`}
            onClick={() => setMode('replay')}
            title="Replay real NSE NIFTY 50 5-minute session bar-by-bar anytime 24/7"
          >
            <Play size={13} /> REPLAY
          </button>

          {mode === 'replay' && activeWorkspace === 'terminal' && (
            <div className="clock-pills">
              <Clock size={13} className="icon-muted" />
              {REPLAY_TIMES.map((t) => (
                <button
                  key={t}
                  className={`clock-pill ${replayClock === t ? 'active' : ''}`}
                  onClick={() => setReplayClock(t)}
                >
                  {t.slice(11)}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Quick Symbol Search & Account Status */}
        <div className="topbar-right">
          <form onSubmit={submitSearch} className="sym-search">
            <Search size={13} />
            <input
              type="text"
              placeholder="NSE Symbol (e.g. TCS, SBIN)..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </form>

          <div className="cash-badge">
            <span className="lbl">AVAIL CASH</span>
            <span className="val">{formatINR(portfolio.cash, 0)}</span>
          </div>

          <div className={`shield-badge ${isPaper ? 'paper' : 'live'}`}>
            {isPaper ? <Shield size={13} /> : <ShieldAlert size={13} />}
            {isPaper ? 'PAPER SAFE' : 'KITE LIVE'}
          </div>

          <button className="icon-btn" onClick={() => setSettingsOpen(true)} title="Broker, AI & Risk Settings">
            <Settings size={17} />
          </button>
        </div>
      </header>

      {activeWorkspace === 'autopilot' ? (
        <AutoPilotCenter
          onSelectSymbol={(sym) => {
            setSymbol(sym);
            setActiveWorkspace('terminal');
          }}
        />
      ) : (
      /* MAIN 3-COLUMN WORKSPACE */
      <div className="workspace-grid">
        {/* LEFT COLUMN: ZERO-FRICTION SCREENER & WATCHLIST */}
        <aside className="left-dock panel">
          <div className="dock-tabs">
            <button className={leftTab === 'orb' ? 'active' : ''} onClick={() => setLeftTab('orb')}>
              <TrendingUp size={13} /> ORB Scan ({orbScan.hits?.length || 0})
            </button>
            <button className={leftTab === 'premarket' ? 'active' : ''} onClick={() => setLeftTab('premarket')}>
              <Compass size={13} /> 9:15 Prep ({premarket.shortlist?.length || 0})
            </button>
            <button className={leftTab === 'positions' ? 'active' : ''} onClick={() => setLeftTab('positions')}>
              <Layers size={13} /> Pos ({positions.length})
            </button>
          </div>

          <div className="watchlist-scroll">
            {leftTab === 'orb' && (
              <>
                <div className="dock-subhead">
                  <span>15m Opening Range Breakouts</span>
                  <button className="mini-icon-btn" onClick={loadWorkspaceOverview} title="Refresh Scan">
                    <RefreshCw size={12} />
                  </button>
                </div>
                {orbScan.fallback_note && <div className="info-note">{orbScan.fallback_note}</div>}
                {(orbScan.hits || []).map((h) => (
                  <div
                    key={h.symbol}
                    className={`watch-row ${symbol === h.symbol ? 'selected' : ''}`}
                    onClick={() => setSymbol(h.symbol)}
                  >
                    <div className="w-top">
                      <span className="w-sym">{h.symbol}</span>
                      <span className="w-price">{formatINR(h.price)}</span>
                    </div>
                    <div className="w-bot">
                      <span className="tag-emerald">
                        {h.pct_over !== undefined ? `+${h.pct_over.toFixed(2)}% over ORH` : (h.setups || []).join(', ')}
                      </span>
                      <span className="w-meta">
                        {h.at ? `@ ${h.at}` : ''} {h.cas ? '• CAS 15:12' : ''}
                      </span>
                    </div>
                  </div>
                ))}
                {(!orbScan.hits || orbScan.hits.length === 0) && (
                  <div className="empty-box">No ORB hits at this timestamp yet. Try advancing the session clock to 09:50 or 10:15!</div>
                )}
              </>
            )}

            {leftTab === 'premarket' && (
              <>
                <div className="dock-subhead">
                  <span>Automated 9:15 AM Shortlist</span>
                </div>
                {(premarket.shortlist || []).map((item) => (
                  <div
                    key={item.symbol}
                    className={`watch-row ${symbol === item.symbol ? 'selected' : ''}`}
                    onClick={() => setSymbol(item.symbol)}
                  >
                    <div className="w-top">
                      <span className="w-sym">{item.symbol}</span>
                      <span className="score-pill">{item.score}</span>
                    </div>
                    <div className="w-bot">
                      <span className={item.gap_or_move_pct >= 0 ? 'txt-emerald' : 'txt-rose'}>
                        {formatPct(item.gap_or_move_pct)} • RVOL {item.rvol_est}x
                      </span>
                      <span className="w-meta">{item.industry.split(' ')[0]}</span>
                    </div>
                  </div>
                ))}
              </>
            )}

            {leftTab === 'positions' && (
              <>
                <div className="dock-subhead">
                  <span>Active Intraday / Paper Positions</span>
                </div>
                {positions.length === 0 ? (
                  <div className="empty-box">
                    No open positions. Approve a sized ticket on the right dock to see live Entry/SL/P&amp;L directly on the chart!
                  </div>
                ) : (
                  positions.map((pos, idx) => {
                    const pSym = String(pos.ticker || pos.symbol || '').toUpperCase();
                    const qty = Number(pos.shares || pos.qty || 0);
                    const avg = Number(pos.avg_cost || pos.price || 0);
                    const cur = pSym === symbol && snap.last_price ? snap.last_price : avg;
                    const pnl = (cur - avg) * qty;
                    return (
                      <div key={idx} className="watch-row" onClick={() => setSymbol(pSym)}>
                        <div className="w-top">
                          <span className="w-sym">{pSym} <small>×{qty}</small></span>
                          <span className={pnl >= 0 ? 'txt-emerald' : 'txt-rose'}>
                            {pnl >= 0 ? '+' : ''}{formatINR(pnl)}
                          </span>
                        </div>
                        <div className="w-bot">
                          <span className="w-meta">Avg {formatINR(avg)}</span>
                          <button
                            className="flatten-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleFlatten(pSym);
                            }}
                          >
                            Flatten
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </>
            )}
          </div>
        </aside>

        {/* CENTER COLUMN: FIXED-SCALE CHART + BOTTOM DEEP ANALYTICS */}
        <main className="center-workspace">
          {/* Active Stock Strip */}
          <div className="symbol-header panel">
            <div className="sym-title-group">
              <h2>{symbol}</h2>
              <span className="sym-price">{formatINR(snap.last_price)}</span>
              <span className={`sym-chg ${(snap.day_change_pct || 0) >= 0 ? 'pos' : 'neg'}`}>
                {formatPct(snap.day_change_pct)}
              </span>
              <span className="meta-chip">{snap.industry || 'NSE EQ'}</span>
              {planObj?.cas && (
                <span className="meta-chip cas" title="F&O Closing Auction Stock: Continuous trading ends 15:15, Zerodha MIS square-off 15:12">
                  CAS F&amp;O • Flat {planObj.flat_by || '15:00'}
                </span>
              )}
              {planObj?.band_pct ? (
                <span className="meta-chip">Band ±{planObj.band_pct}%</span>
              ) : (
                <span className="meta-chip">No Fixed Circuit (F&amp;O)</span>
              )}
            </div>

            <div className="quick-tickers">
              {['RELIANCE', 'TCS', 'SBIN', 'MARUTI', 'HCLTECH', 'TITAN', 'HDFCBANK'].map((s) => (
                <button
                  key={s}
                  className={`ticker-chip ${symbol === s ? 'active' : ''}`}
                  onClick={() => setSymbol(s)}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>

          {/* Fixed-Percentage Chart */}
          <div className="chart-panel panel">
            {loadingChart && <div className="chart-loading-badge">Syncing Bars &amp; SMC...</div>}
            <FixedScaleChart
              symbol={symbol}
              candles={chartState?.candles || []}
              vwapSeries={chartState?.vwap_series || []}
              instBarTimes={chartState?.institutional_bar_times || []}
              smc={snap.smc}
              levels={snap.levels}
              prevClose={snap.prev_close}
              recommendedScalePct={snap.recommended_fixed_scale_pct || 10}
              scaleMode={scaleMode}
              onScaleModeChange={setScaleMode}
              interval={interval}
              onIntervalChange={setIntervalTf}
              tradePlan={tradePlan}
              openPosition={activeOpenPosition}
            />
          </div>

          {/* Bottom Intelligence Deck */}
          <div className="bottom-deck panel">
            <div className="deck-tabs">
              <button className={bottomTab === 'timemachine' ? 'active' : ''} onClick={() => setBottomTab('timemachine')}>
                <Activity size={13} /> Time Machine (Monte Carlo + 60d Net-of-Charges)
              </button>
              <button className={bottomTab === 'premarket' ? 'active' : ''} onClick={() => setBottomTab('premarket')}>
                <Compass size={13} /> Phase 1: Morning 9:15 Macro → Sector Funnel
              </button>
              <button className={bottomTab === 'intel' ? 'active' : ''} onClick={() => setBottomTab('intel')}>
                <FileText size={13} /> NSE Filings, XBRL Quarterly Results &amp; SEBI Insiders
              </button>
            </div>

            <div className="deck-body">
              {bottomTab === 'timemachine' && (
                <TimeMachineFan tm={tradePlan?.timemachine} plan={planObj} />
              )}

              {bottomTab === 'premarket' && (
                <div className="premarket-deck">
                  <div className="macro-strip">
                    {(premarket.macro_cues || []).map((c) => (
                      <div key={c.id} className="macro-pill">
                        <span className="m-lbl">{c.label}</span>
                        <span className="m-val">
                          {c.last.toLocaleString()} <strong className={c.change_pct >= 0 ? 'txt-emerald' : 'txt-rose'}>{formatPct(c.change_pct)}</strong>
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="sector-cards">
                    {(premarket.sector_mapping || []).map((sec, i) => (
                      <div key={i} className="sector-card">
                        <div className="sec-head">
                          <strong>{sec.sector}</strong>
                          <span className="tag-emerald">{sec.bias}</span>
                        </div>
                        <p>{sec.catalyst}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {bottomTab === 'intel' && (
                <div className="intel-grid">
                  <div className="intel-col">
                    <h4>NSE Corporate Announcements (`india-news`)</h4>
                    {(intel?.news?.items || []).slice(0, 5).map((item, i) => (
                      <div key={i} className="intel-item">
                        <span className="i-time">{item.time_ist || item.source}</span>
                        <a href={item.link} target="_blank" rel="noreferrer">{item.title}</a>
                      </div>
                    ))}
                    {(!intel?.news?.items || intel.news.items.length === 0) && (
                      <div className="hint-txt">No recent non-routine filings in window.</div>
                    )}
                  </div>

                  <div className="intel-col">
                    <h4>NSE XBRL Quarterly Financials (`india-analyst`)</h4>
                    {intel?.financials?.result?.rows ? (
                      <table className="mini-table">
                        <thead>
                          <tr>
                            <th>Quarter</th>
                            <th>Rev (Cr)</th>
                            <th>PAT (Cr)</th>
                            <th>EPS</th>
                          </tr>
                        </thead>
                        <tbody>
                          {intel.financials.result.rows.slice(0, 4).map((q, idx) => (
                            <tr key={idx}>
                              <td>{q.fiscal || q.end}</td>
                              <td>{q.revenue ? Math.round(q.revenue / 1e7).toLocaleString() : '—'}</td>
                              <td>{q.net_profit ? Math.round(q.net_profit / 1e7).toLocaleString() : '—'}</td>
                              <td>{q.eps_diluted ?? '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : (
                      <div className="hint-txt">Select RELIANCE / HDFCBANK in Replay or switch to Live NSE to parse XBRL filings.</div>
                    )}
                  </div>

                  <div className="intel-col">
                    <h4>SEBI PIT &amp; Bulk/Block Deals (`india-insiders`)</h4>
                    {(intel?.insiders_pit || []).slice(0, 3).map((p, i) => (
                      <div key={`pit-${i}`} className="intel-item">
                        <span className="tag-emerald">{p.action || 'PIT'}</span> {p.person}: {Number(p.shares || 0).toLocaleString()} sh
                      </div>
                    ))}
                    {(intel?.bulk_deals || []).slice(0, 3).map((d, i) => (
                      <div key={`deal-${i}`} className="intel-item">
                        <span className="i-time">{d.symbol} ({d.side})</span> {d.client}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </main>

        {/* RIGHT COLUMN: REAL-TIME AI TRADE VALIDATOR + INDIA RISK & ORDER TICKET */}
        <aside className="right-dock">
          {/* Phase 4: Real-Time AI Trade Validator */}
          <section className="validator-card panel">
            <div className="card-head">
              <div className="head-title"><Brain size={15} className="icon-cyan" /> AI Trade Validator</div>
              <button className="gemini-btn" onClick={handleAskGemini} disabled={loadingAi}>
                <Sparkles size={12} /> {loadingAi ? 'Analyzing...' : 'Ask Gemini'}
              </button>
            </div>

            <div className="score-banner">
              <div className={`score-circle ${(chartState?.score || 0) >= 72 ? 'high' : (chartState?.score || 0) >= 55 ? 'mid' : 'low'}`}>
                {chartState?.score ?? '—'}
              </div>
              <div>
                <div className="verdict-chip">{chartState?.verdict_label || 'EVALUATING'}</div>
                <div className="ai-src-lbl">Engine: {chartState?.ai_source || 'quant'}</div>
              </div>
            </div>

            <div className="tech-metrics-grid">
              <div className="metric-cell">
                <span className="lbl">VWAP Dist</span>
                <span className={`val ${(snap.vwap_dist_pct || 0) >= 0 ? 'txt-emerald' : 'txt-rose'}`}>
                  {formatPct(snap.vwap_dist_pct)}
                </span>
                <span className="sub">{formatINR(snap.vwap)}</span>
              </div>
              <div className="metric-cell">
                <span className="lbl">Rel Volume</span>
                <span className={`val ${(snap.rvol || 0) >= 1.5 ? 'txt-cyan' : ''}`}>
                  {snap.rvol ?? '—'}x
                </span>
                <span className="sub">{snap.institutional_bars_count || 0} inst bars</span>
              </div>
              <div className="metric-cell">
                <span className="lbl">Choppiness</span>
                <span className={`val ${(snap.choppiness_14 || 50) < 42 ? 'txt-emerald' : (snap.choppiness_14 || 50) > 58 ? 'txt-rose' : 'txt-amber'}`}>
                  {snap.choppiness_14 ?? '—'}
                </span>
                <span className="sub">{snap.chop_regime || '—'}</span>
              </div>
              <div className="metric-cell">
                <span className="lbl">RSI (14)</span>
                <span className="val">{snap.rsi_14 ?? '—'}</span>
                <span className="sub">ATR {formatINR(snap.atr_14)}</span>
              </div>
            </div>

            <div className="smc-strip">
              <strong>SMC:</strong> <span className={snap.smc?.bias === 'BULLISH' ? 'txt-emerald' : snap.smc?.bias === 'BEARISH' ? 'txt-rose' : ''}>{snap.smc?.bias || 'NEUTRAL'}</span> — {snap.smc?.last_event}
            </div>

            <p className="ai-narrative">{chartState?.ai_narrative}</p>
          </section>

          {/* India-Day-Trader Exit + Rupee Budget + Risk Gatekeeper + Execution Ticket */}
          <section className="ticket-card panel">
            <div className="card-head">
              <div className="head-title"><Shield size={15} className="icon-emerald" /> Order Sizer &amp; Risk Gate</div>
              {loadingPlan && <span className="sub-txt">Sizing...</span>}
            </div>

            <div className="plan-controls">
              <div>
                <label>Stop Rule (`india-exit`)</label>
                <select value={stopRule} onChange={(e) => setStopRule(e.target.value)}>
                  <option value="or-mid">OR Midpoint (Default)</option>
                  <option value="or-low">OR Low</option>
                  <option value="pct:0.8">0.8% Below Entry</option>
                  <option value="pct:1.2">1.2% Below Entry</option>
                </select>
              </div>
              <div>
                <label>Target Rule</label>
                <select value={targetRule} onChange={(e) => setTargetRule(e.target.value)}>
                  <option value="1R">1.0R Target</option>
                  <option value="1.5R">1.5R Target</option>
                  <option value="2R">2.0R Target</option>
                  <option value="3R">3.0R Target</option>
                </select>
              </div>
              <button className="secondary-btn recalc-btn" onClick={handleRebuildPlan} disabled={loadingPlan}>
                Recalculate
              </button>
            </div>

            {planObj && (
              <div className="ticket-summary">
                <div className="price-trio">
                  <div><span>Entry</span><strong>{formatINR(planObj.entry)}</strong></div>
                  <div><span>Stop (Tick {planObj.tick})</span><strong className="txt-rose">{formatINR(planObj.stop)}</strong></div>
                  <div><span>Target ({planObj.reward_risk}R)</span><strong className="txt-emerald">{formatINR(planObj.target)}</strong></div>
                </div>

                {sizingObj && (
                  <div className="sizing-breakdown">
                    <div className="sz-row">
                      <span>Sized Qty (`india-budget`)</span>
                      <strong>{sizingObj.shares} shares ({formatINR(sizingObj.position_inr, 0)})</strong>
                    </div>
                    <div className="sz-row">
                      <span>Zerodha Charges (STT+GST+Stamp)</span>
                      <span>{formatINR(sizingObj.charges?.total || riskResult?.charges)}</span>
                    </div>
                    <div className="sz-row">
                      <span>Total Max Loss (incl. Charges)</span>
                      <strong className="txt-rose">{formatINR(sizingObj.max_loss_inr || riskResult?.max_loss)}</strong>
                    </div>
                  </div>
                )}

                {riskResult && (
                  <div className={`risk-box ${riskResult.verdict === 'PASS' ? 'pass' : 'block'}`}>
                    <div className="risk-verdict-line">
                      {riskResult.verdict === 'PASS' ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                      <strong>india-risk: {riskResult.verdict}</strong>
                      <span className="flat-note">Flat by {planObj.flat_by} IST</span>
                    </div>
                    {(riskResult.reasons || []).map((r, i) => (
                      <div key={i} className="risk-reason">• {r}</div>
                    ))}
                    {(riskResult.warnings || []).slice(0, 2).map((w, i) => (
                      <div key={i} className="risk-warn">~ {w}</div>
                    ))}
                  </div>
                )}

                {orderProposal && (
                  <>
                    <div className="exec-actions">
                      <button
                        className="primary-btn full-w"
                        disabled={riskResult?.verdict === 'BLOCK'}
                        onClick={() => handleExecuteOrder(false)}
                      >
                        {riskResult?.verdict === 'BLOCK'
                          ? 'Blocked by india-risk'
                          : `Approve & Fill Paper BUY ${orderProposal.quantity} ${symbol}`}
                      </button>

                      {!isPaper && riskResult?.verdict === 'PASS' && (
                        <button
                          className="kite-live-btn full-w"
                          onClick={() => {
                            if (window.confirm(`Send LIVE MIS BUY ${orderProposal.quantity} NSE:${symbol} to Zerodha Kite?`)) {
                              handleExecuteOrder(true);
                            }
                          }}
                        >
                          Send Live Order to Zerodha Kite
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      className="link-btn"
                      onClick={() => setShowKiteJson((v) => !v)}
                    >
                      {showKiteJson ? 'Hide' : 'Inspect'} Exact Kite `place_order` Ticket JSON
                    </button>

                    {showKiteJson && (
                      <pre className="json-preview">
                        {JSON.stringify(
                          {
                            variety: orderProposal.variety,
                            exchange: orderProposal.exchange,
                            tradingsymbol: orderProposal.tradingsymbol,
                            transaction_type: orderProposal.transaction_type,
                            quantity: orderProposal.quantity,
                            product: orderProposal.product,
                            order_type: orderProposal.order_type,
                            validity: orderProposal.validity,
                          },
                          null,
                          2
                        )}
                      </pre>
                    )}
                  </>
                )}

                {execFeedback && <div className="exec-toast">{execFeedback}</div>}
              </div>
            )}
          </section>
        </aside>
      </div>
      )}

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        integrations={statusData?.integrations}
        tradingConfig={statusData?.trading_config}
        onSaved={(updated) => {
          setStatusData((prev) => ({ ...prev, ...updated }));
          setSettingsOpen(false);
          loadWorkspaceOverview();
          loadSymbolSuite(symbol, false);
        }}
      />
    </div>
  );
}
