import React, { useState, useEffect } from 'react';
import { X, Key, ShieldCheck, ExternalLink, Copy, Check, Globe } from 'lucide-react';
import { apiFetch } from '../utils/indianFormat';

export default function SettingsModal({ open, onClose, integrations, tradingConfig, onSaved }) {
  const [dataProvider, setDataProvider] = useState(integrations?.data_provider || 'auto');
  const [execBroker, setExecBroker] = useState(integrations?.execution_broker || 'zerodha_paper');

  const [kiteApiKey, setKiteApiKey] = useState('');
  const [kiteApiSecret, setKiteApiSecret] = useState('');
  const [kiteAccessToken, setKiteAccessToken] = useState('');
  const [kiteRequestToken, setKiteRequestToken] = useState('');
  const [fyersAppId, setFyersAppId] = useState(integrations?.fyers?.app_id || '');
  const [fyersRedirectUri, setFyersRedirectUri] = useState(
    integrations?.fyers?.redirect_uri || 'http://127.0.0.1:8000/api/auth/fyers/callback'
  );
  const [fyersSecret, setFyersSecret] = useState('');
  const [fyersToken, setFyersToken] = useState('');
  const [fyersAuthCode, setFyersAuthCode] = useState('');
  const [geminiKey, setGeminiKey] = useState('');

  const [zeroIpEnabled, setZeroIpEnabled] = useState(Boolean(integrations?.zero_ip?.enabled));
  const [zeroIpProxyUrl, setZeroIpProxyUrl] = useState(
    integrations?.zero_ip?.proxy_url || 'https://zeroip.snipy.in:8443'
  );
  const [zeroIpIpv6, setZeroIpIpv6] = useState(integrations?.zero_ip?.ipv6 || '');
  const [zeroIpApiKey, setZeroIpApiKey] = useState('');
  const [testingZeroIp, setTestingZeroIp] = useState(false);

  const [budget, setBudget] = useState(tradingConfig?.budget || 50000);
  const [maxLoss, setMaxLoss] = useState(tradingConfig?.max_loss_per_trade_inr || 500);
  const [maxDailyLoss, setMaxDailyLoss] = useState(tradingConfig?.max_daily_loss_inr || 1500);
  const [maxTrades, setMaxTrades] = useState(tradingConfig?.max_trades_per_day || 3);
  const [minRR, setMinRR] = useState(tradingConfig?.min_reward_risk || 1.0);

  const [saving, setSaving] = useState(false);
  const [copiedMcp, setCopiedMcp] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  // Re-sync form fields from the server each time the modal opens
  useEffect(() => {
    if (!open) return;
    setDataProvider(integrations?.data_provider || 'auto');
    setExecBroker(integrations?.execution_broker || 'zerodha_paper');
    setFyersAppId(integrations?.fyers?.app_id || '');
    setFyersRedirectUri(
      integrations?.fyers?.redirect_uri || 'http://127.0.0.1:8000/api/auth/fyers/callback'
    );
    setZeroIpEnabled(Boolean(integrations?.zero_ip?.enabled));
    setZeroIpProxyUrl(integrations?.zero_ip?.proxy_url || 'https://zeroip.snipy.in:8443');
    setZeroIpIpv6(integrations?.zero_ip?.ipv6 || '');
    setZeroIpApiKey('');
    setBudget(tradingConfig?.budget || 50000);
    setMaxLoss(tradingConfig?.max_loss_per_trade_inr || 500);
    setMaxDailyLoss(tradingConfig?.max_daily_loss_inr || 1500);
    setMaxTrades(tradingConfig?.max_trades_per_day || 3);
    setMinRR(tradingConfig?.min_reward_risk || 1.0);
  }, [open, integrations, tradingConfig]);

  if (!open) return null;

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setStatusMsg('');
    try {
      const payload = {
        integrations: {
          data_provider: dataProvider,
          execution_broker: execBroker,
          kite: {
            ...(kiteApiKey ? { api_key: kiteApiKey } : {}),
            ...(kiteApiSecret ? { api_secret: kiteApiSecret } : {}),
            ...(kiteAccessToken ? { access_token: kiteAccessToken } : {}),
          },
          fyers: {
            app_id: fyersAppId,
            redirect_uri: fyersRedirectUri,
            ...(fyersSecret ? { secret_id: fyersSecret } : {}),
            ...(fyersToken ? { access_token: fyersToken } : {}),
          },
          gemini: {
            ...(geminiKey ? { api_key: geminiKey } : {}),
          },
          zero_ip: {
            enabled: zeroIpEnabled,
            proxy_url: zeroIpProxyUrl,
            ipv6: zeroIpIpv6,
            ...(zeroIpApiKey ? { api_key: zeroIpApiKey } : {}),
          },
        },
        trading_config: {
          budget: Number(budget),
          max_loss_per_trade_inr: Number(maxLoss),
          max_daily_loss_inr: Number(maxDailyLoss),
          max_trades_per_day: Number(maxTrades),
          min_reward_risk: Number(minRR),
          paper: execBroker === 'zerodha_paper',
        },
      };
      const res = await apiFetch('/api/settings', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setZeroIpApiKey('');
      setStatusMsg('Settings saved successfully.');
      onSaved(res);
    } catch (err) {
      setStatusMsg(`Error: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleTestZeroIp = async () => {
    setTestingZeroIp(true);
    setStatusMsg('');
    try {
      const res = await apiFetch('/api/zero-ip/test', {
        method: 'POST',
        body: JSON.stringify({
          proxy_url: zeroIpProxyUrl,
          ipv6: zeroIpIpv6,
          ...(zeroIpApiKey ? { api_key: zeroIpApiKey } : {}),
          target_host: 'api.kite.trade',
        }),
      });
      setStatusMsg(res.ok ? res.message : `Static IP test failed: ${res.error}`);
    } catch (err) {
      setStatusMsg(`Static IP test error: ${err.message}`);
    } finally {
      setTestingZeroIp(false);
    }
  };

  const openKiteOAuth = async () => {
    try {
      await apiFetch('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          integrations: {
            kite: {
              ...(kiteApiKey ? { api_key: kiteApiKey } : {}),
              ...(kiteApiSecret ? { api_secret: kiteApiSecret } : {}),
            },
          },
        }),
      });
      const res = await apiFetch('/api/auth/kite/login-url');
      if (res.login_url) window.open(res.login_url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setStatusMsg(err.message);
    }
  };

  const exchangeKiteReqToken = async () => {
    try {
      const res = await apiFetch('/api/auth/kite/exchange', {
        method: 'POST',
        body: JSON.stringify({ request_token: kiteRequestToken }),
      });
      setStatusMsg(res.ok ? res.message : `Kite error: ${res.error}`);
    } catch (err) {
      setStatusMsg(err.message);
    }
  };

  const openFyersOAuth = async () => {
    try {
      await apiFetch('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          integrations: {
            fyers: {
              app_id: fyersAppId,
              redirect_uri: fyersRedirectUri,
              ...(fyersSecret ? { secret_id: fyersSecret } : {}),
            },
          },
        }),
      });
      const res = await apiFetch('/api/auth/fyers/url');
      if (res.auth_url) window.open(res.auth_url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setStatusMsg(err.message);
    }
  };

  const exchangeFyersCode = async () => {
    try {
      const res = await apiFetch('/api/auth/fyers/exchange', {
        method: 'POST',
        body: JSON.stringify({ auth_code: fyersAuthCode }),
      });
      setStatusMsg(res.ok ? res.message : `Fyers error: ${res.error}`);
    } catch (err) {
      setStatusMsg(err.message);
    }
  };

  const copyKiteMcp = () => {
    const snippet = JSON.stringify(
      { mcpServers: { kite: { url: 'https://mcp.kite.trade/mcp' } } },
      null,
      2
    );
    navigator.clipboard.writeText(snippet);
    setCopiedMcp(true);
    setTimeout(() => setCopiedMcp(false), 2000);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h3>Broker Feeds, Gemini AI &amp; Risk Rules</h3>
            <p className="sub-txt">Hybrid ₹0/mo setup: Fyers v3 (free live/1m data) + Zerodha Kite Personal / MCP (free order routing)</p>
          </div>
          <button className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>

        <form onSubmit={handleSave} className="modal-body">
          <div className="settings-two-col">
            <div className="settings-section">
              <h4><ShieldCheck size={14} /> Execution &amp; Data Routing</h4>
              <label>Market Data Provider</label>
              <select value={dataProvider} onChange={(e) => setDataProvider(e.target.value)}>
                <option value="auto">Auto (Fyers v3 if set → Yahoo + NSE Public)</option>
                <option value="fyers">Fyers API v3 (₹0/mo Live + 1m/5m Candles)</option>
                <option value="yahoo">Yahoo Finance + NSE Archives (Zero-Key)</option>
              </select>

              <label>Order Execution Mode</label>
              <select value={execBroker} onChange={(e) => setExecBroker(e.target.value)}>
                <option value="zerodha_paper">Paper Trading Simulator (Recommended Default)</option>
                <option value="kite_live">Zerodha Kite Personal / Connect API (Live Orders)</option>
              </select>

              <h4 style={{ marginTop: 14 }}><Key size={14} /> Zerodha Kite Auto-Pilot (₹0 Personal Tier)</h4>
              <p className="hint-txt">
                Status: {integrations?.kite?.configured ? '✅ Ready for Live Auto-Pilot' : '⚪ Enter API Key & Secret below'} • Redirect URL: <code>http://127.0.0.1:8000/api/auth/kite/callback</code>
              </p>
              <input
                type="text"
                placeholder="Kite API Key (from developers.kite.trade)"
                value={kiteApiKey}
                onChange={(e) => setKiteApiKey(e.target.value)}
              />
              <input
                type="password"
                placeholder="Kite API Secret (for daily auto-token checksum)"
                value={kiteApiSecret}
                onChange={(e) => setKiteApiSecret(e.target.value)}
              />
              <div className="inline-row">
                <button type="button" className="primary-btn" onClick={openKiteOAuth} style={{ padding: '5px 9px' }}>
                  <ExternalLink size={12} /> 1-Click Kite Login
                </button>
                <input
                  type="text"
                  placeholder="Or paste request_token"
                  value={kiteRequestToken}
                  onChange={(e) => setKiteRequestToken(e.target.value)}
                />
                <button type="button" className="secondary-btn" onClick={exchangeKiteReqToken}>
                  Activate
                </button>
              </div>
              <input
                type="password"
                placeholder="Or paste Kite Access Token directly"
                value={kiteAccessToken}
                onChange={(e) => setKiteAccessToken(e.target.value)}
              />
              <button type="button" className="secondary-btn" onClick={copyKiteMcp}>
                {copiedMcp ? <Check size={13} /> : <Copy size={13} />}
                {copiedMcp ? 'Copied mcp.kite.trade Config!' : 'Copy Zerodha Kite MCP Config'}
              </button>
            </div>

            <div className="settings-section">
              <h4><Key size={14} /> Fyers API v3 (₹0 Free Live &amp; Intraday Data)</h4>
              <p className="hint-txt">
                Status: {integrations?.fyers?.configured ? '✅ Connected' : '⚪ Optional (Yahoo fallback active)'}
              </p>
              <input
                type="text"
                placeholder="Fyers App ID (e.g. ABCD12345-100)"
                value={fyersAppId}
                onChange={(e) => setFyersAppId(e.target.value)}
              />
              <input
                type="password"
                placeholder="Fyers Secret ID"
                value={fyersSecret}
                onChange={(e) => setFyersSecret(e.target.value)}
              />
              <input
                type="text"
                placeholder="Redirect URL (must match Fyers Dashboard)"
                value={fyersRedirectUri}
                onChange={(e) => setFyersRedirectUri(e.target.value)}
              />
              <input
                type="password"
                placeholder="Or paste Fyers Access Token directly"
                value={fyersToken}
                onChange={(e) => setFyersToken(e.target.value)}
              />
              <div className="inline-row">
                <button type="button" className="secondary-btn" onClick={openFyersOAuth}>
                  <ExternalLink size={12} /> 1. Get Auth Code
                </button>
                <input
                  type="text"
                  placeholder="Paste auth_code"
                  value={fyersAuthCode}
                  onChange={(e) => setFyersAuthCode(e.target.value)}
                />
                <button type="button" className="secondary-btn" onClick={exchangeFyersCode}>
                  2. Exchange
                </button>
              </div>

              <h4 style={{ marginTop: 14 }}><Key size={14} /> Gemini AI Validator (`gemini-2.5-flash`)</h4>
              <p className="hint-txt">
                Status: {integrations?.gemini?.configured ? '✅ Active' : '⚪ Deterministic Quant Fallback Active'}
              </p>
              <input
                type="password"
                placeholder="GEMINI_API_KEY (optional — works without key too)"
                value={geminiKey}
                onChange={(e) => setGeminiKey(e.target.value)}
              />
            </div>
          </div>

          <div className="settings-section settings-static-ip">
            <div className="static-ip-head">
              <h4><Globe size={14} /> Static IPv6 Order Proxy (Snipy Zero IP — SEBI Orders Only)</h4>
              <label className="settings-checkbox-row">
                <input
                  type="checkbox"
                  checked={zeroIpEnabled}
                  onChange={(e) => setZeroIpEnabled(e.target.checked)}
                />
                <span>Route Broker Orders via Static IPv6</span>
              </label>
            </div>
            <p className="hint-txt">
              Status:{' '}
              {integrations?.zero_ip?.active
                ? `Active (${integrations.zero_ip.ipv6})`
                : integrations?.zero_ip?.configured
                  ? 'Configured (toggle on to route orders)'
                  : 'Not configured (direct egress)'}{' '}
              • Only broker order API calls (place, modify, cancel) use this tunnel. Market data, quotes, OAuth, and AI stay direct.
            </p>
            <div className="static-ip-grid">
              <div>
                <label>Proxy URL</label>
                <input
                  type="text"
                  placeholder="https://zeroip.snipy.in:8443"
                  value={zeroIpProxyUrl}
                  onChange={(e) => setZeroIpProxyUrl(e.target.value)}
                />
              </div>
              <div>
                <label>Dedicated Static IPv6 (Whitelist at Broker)</label>
                <input
                  type="text"
                  placeholder="e.g. 2406:da1a:xxxx:xxxx::1"
                  value={zeroIpIpv6}
                  onChange={(e) => setZeroIpIpv6(e.target.value)}
                />
              </div>
              <div>
                <label>Zero IP API Key {integrations?.zero_ip?.api_key ? `(Saved: ${integrations.zero_ip.api_key})` : ''}</label>
                <input
                  type="password"
                  placeholder="zero_ip_..."
                  value={zeroIpApiKey}
                  onChange={(e) => setZeroIpApiKey(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="secondary-btn"
                onClick={handleTestZeroIp}
                disabled={testingZeroIp}
              >
                {testingZeroIp ? 'Testing...' : 'Test Tunnel'}
              </button>
            </div>
          </div>

          <div className="settings-risk-bar">
            <div>
              <label>Capital Budget (₹)</label>
              <input type="number" value={budget} onChange={(e) => setBudget(e.target.value)} />
            </div>
            <div>
              <label>Max Loss / Trade (₹)</label>
              <input type="number" value={maxLoss} onChange={(e) => setMaxLoss(e.target.value)} />
            </div>
            <div>
              <label>Max Daily Loss (₹)</label>
              <input type="number" value={maxDailyLoss} onChange={(e) => setMaxDailyLoss(e.target.value)} />
            </div>
            <div>
              <label>Max Trades / Day</label>
              <input type="number" value={maxTrades} onChange={(e) => setMaxTrades(e.target.value)} />
            </div>
            <div>
              <label>Min Reward:Risk</label>
              <input type="number" step="0.1" value={minRR} onChange={(e) => setMinRR(e.target.value)} />
            </div>
          </div>

          {statusMsg && <div className="status-banner">{statusMsg}</div>}

          <div className="modal-footer">
            <button type="button" className="secondary-btn" onClick={onClose}>Cancel</button>
            <button type="submit" className="primary-btn" disabled={saving}>
              {saving ? 'Saving...' : 'Save Configuration'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
