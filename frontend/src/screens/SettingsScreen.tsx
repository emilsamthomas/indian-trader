import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { quantApi } from '../api/client';
import type { DaemonState, ExecutionMode, RiskProfile } from '../api/types';
import { StrategyAcceptancePanel } from '../components/StrategyAcceptancePanel';

interface SettingsScreenProps {
  daemonState?: DaemonState;
  demoMode: boolean;
}

const DEFAULT_FORM_RISK: RiskProfile = {
  capital_inr: 30000,
  max_leverage: 2.0,
  max_position_pct_of_buying_power: 55.0,
  risk_per_trade_pct: 1.0,
  daily_loss_limit_pct: 2.0,
  max_trades_per_day: 3,
  max_concurrent_positions: 2,
  min_net_rr: 1.45,
  max_charge_to_risk_pct: 20.0,
  breakeven_trigger_r: 1.2,
  trail_trigger_r: 1.55,
  no_entry_before: '09:30',
  no_entry_after: '13:30',
  cas_flat_by: '15:00',
  non_cas_flat_by: '15:10',
};

const MODE_OPTIONS: Array<{ value: ExecutionMode; label: string; detail: string }> = [
  { value: 'live_paper', label: 'Paper Auto-Pilot', detail: 'Real NSE data, zero live capital risk' },
  { value: 'kite_live', label: 'Kite Live', detail: 'Live MIS orders via Zerodha Kite + Zero IP gate' },
  { value: 'replay_sim', label: 'Replay Sim', detail: 'Deterministic offline NIFTY50 session replay' },
];

export function SettingsScreen({ daemonState, demoMode }: SettingsScreenProps) {
  const queryClient = useQueryClient();

  const settingsQuery = useQuery({
    queryKey: ['settings', demoMode],
    queryFn: () => quantApi.getSettings(demoMode),
  });

  const baseRisk = daemonState?.risk_profile || DEFAULT_FORM_RISK;
  const baseMode = daemonState?.execution_mode || 'live_paper';
  const baseProvider = settingsQuery.data?.integrations?.data_provider || 'auto';

  const [riskDraft, setRiskDraft] = useState<Partial<RiskProfile>>({});
  const [modeDraft, setModeDraft] = useState<ExecutionMode | null>(null);
  const [providerDraft, setProviderDraft] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const formRisk: RiskProfile = { ...baseRisk, ...riskDraft };
  const selectedMode: ExecutionMode = modeDraft ?? baseMode;
  const selectedProvider: string = providerDraft ?? baseProvider;

  const saveMutation = useMutation({
    mutationFn: async () => {
      const execBroker = selectedMode === 'kite_live' ? 'kite_live' : 'zerodha_paper';
      const maxLossTrade = Number(
        ((formRisk.capital_inr * formRisk.risk_per_trade_pct) / 100).toFixed(2)
      );
      const maxDailyLoss = Number(
        ((formRisk.capital_inr * formRisk.daily_loss_limit_pct) / 100).toFixed(2)
      );

      await quantApi.updateSettings(
        {
          integrations: {
            data_provider: selectedProvider,
            execution_broker: execBroker,
            mode: selectedMode === 'replay_sim' ? 'replay' : 'live',
          },
          trading_config: {
            budget: Number(formRisk.capital_inr),
            max_loss_per_trade_inr: maxLossTrade,
            max_daily_loss_inr: maxDailyLoss,
            max_trades_per_day: Number(formRisk.max_trades_per_day),
            min_reward_risk: Number(formRisk.min_net_rr),
            max_leverage: Number(formRisk.max_leverage),
            paper: execBroker === 'zerodha_paper',
          },
        },
        demoMode
      );

      await quantApi.updateAutopilotConfig(
        {
          execution_mode: selectedMode,
          risk_profile: formRisk,
        },
        demoMode
      );
    },
    onSuccess: () => {
      setRiskDraft({});
      setModeDraft(null);
      setProviderDraft(null);
      setSaveNotice({ ok: true, text: 'Risk profile and execution mode saved.' });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: ['state'] });
    },
    onError: (err) => {
      setSaveNotice({ ok: false, text: (err as Error).message });
    },
  });

  const updateField = <K extends keyof RiskProfile>(key: K, value: RiskProfile[K]) => {
    setSaveNotice(null);
    setRiskDraft((prev) => ({ ...prev, [key]: value }));
  };

  const integ = settingsQuery.data?.integrations;

  return (
    <div className="flex flex-col gap-3">
      <StrategyAcceptancePanel
        acceptance={daemonState?.strategy_acceptance}
        enabledStrategies={daemonState?.enabled_strategies}
        executionMode={selectedMode}
      />

      <div className="grid grid-cols-1 lg:grid-cols-[1.25fr_1fr] gap-3">
      {/* LEFT: Risk Profile Form & Mode Switch */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="bg-[#0c111c] border border-[#1c2536] rounded-md p-3.5 flex flex-col gap-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#1c2536]">
          <div>
            <h1 className="text-sm font-semibold text-[#f1f5f9]">Risk Profile &amp; Execution Mode</h1>
            <p className="text-xs text-[#8b9bb4]">
              Server enforces hard safety ceilings (₹50,000 cap, 2x leverage, 1% trade risk, 2% daily loss).
            </p>
          </div>
          <button
            type="submit"
            disabled={saveMutation.isPending}
            className="px-3.5 py-1.5 text-xs font-semibold text-[#041018] bg-sky-400 hover:bg-sky-300 disabled:opacity-50 rounded transition-colors cursor-pointer whitespace-nowrap"
          >
            {saveMutation.isPending ? 'Saving…' : 'Save Settings'}
          </button>
        </div>

        {/* Mode Switch */}
        <div>
          <label className="block text-xs font-semibold text-[#cbd5e1] mb-1.5">
            Execution Mode
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {MODE_OPTIONS.map((opt) => {
              const active = selectedMode === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setSaveNotice(null);
                    setModeDraft(opt.value);
                  }}
                  className={`p-2.5 text-left rounded border transition-colors cursor-pointer ${
                    active
                      ? opt.value === 'kite_live'
                        ? 'bg-emerald-500/15 border-emerald-500/50 text-[#f1f5f9]'
                        : 'bg-sky-500/15 border-sky-500/50 text-[#f1f5f9]'
                      : 'bg-[#080c14] border-[#1c2536] text-[#94a3b8] hover:border-[#2c3a52]'
                  }`}
                >
                  <div className="text-xs font-semibold">{opt.label}</div>
                  <div className="text-[11px] text-[#8b9bb4] mt-0.5">{opt.detail}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Risk Parameters Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <div>
            <label htmlFor="rf-capital" className="block text-[11px] text-[#8b9bb4] mb-1">
              Capital (₹, max 50,000)
            </label>
            <input
              id="rf-capital"
              type="number"
              min={5000}
              max={50000}
              step={1000}
              value={formRisk.capital_inr}
              onChange={(e) => updateField('capital_inr', Number(e.target.value))}
              className="w-full px-2.5 py-1.5 text-xs tabular-mono bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="rf-lev" className="block text-[11px] text-[#8b9bb4] mb-1">
              Max Leverage (1.0x – 2.0x)
            </label>
            <input
              id="rf-lev"
              type="number"
              min={1}
              max={2}
              step={0.25}
              value={formRisk.max_leverage}
              onChange={(e) => updateField('max_leverage', Number(e.target.value))}
              className="w-full px-2.5 py-1.5 text-xs tabular-mono bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="rf-rpt" className="block text-[11px] text-[#8b9bb4] mb-1">
              Risk / Trade (%, max 1.0)
            </label>
            <input
              id="rf-rpt"
              type="number"
              min={0.25}
              max={1}
              step={0.05}
              value={formRisk.risk_per_trade_pct}
              onChange={(e) => updateField('risk_per_trade_pct', Number(e.target.value))}
              className="w-full px-2.5 py-1.5 text-xs tabular-mono bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="rf-dll" className="block text-[11px] text-[#8b9bb4] mb-1">
              Daily Loss Limit (%, max 2.0)
            </label>
            <input
              id="rf-dll"
              type="number"
              min={0.5}
              max={2}
              step={0.1}
              value={formRisk.daily_loss_limit_pct}
              onChange={(e) => updateField('daily_loss_limit_pct', Number(e.target.value))}
              className="w-full px-2.5 py-1.5 text-xs tabular-mono bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="rf-mtd" className="block text-[11px] text-[#8b9bb4] mb-1">
              Max Trades / Day (max 3)
            </label>
            <input
              id="rf-mtd"
              type="number"
              min={1}
              max={3}
              step={1}
              value={formRisk.max_trades_per_day}
              onChange={(e) => updateField('max_trades_per_day', Number(e.target.value))}
              className="w-full px-2.5 py-1.5 text-xs tabular-mono bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="rf-mcp" className="block text-[11px] text-[#8b9bb4] mb-1">
              Max Concurrent (max 2)
            </label>
            <input
              id="rf-mcp"
              type="number"
              min={1}
              max={2}
              step={1}
              value={formRisk.max_concurrent_positions}
              onChange={(e) => updateField('max_concurrent_positions', Number(e.target.value))}
              className="w-full px-2.5 py-1.5 text-xs tabular-mono bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="rf-rr" className="block text-[11px] text-[#8b9bb4] mb-1">
              Min Net R:R (min 1.45)
            </label>
            <input
              id="rf-rr"
              type="number"
              min={1.45}
              max={5}
              step={0.05}
              value={formRisk.min_net_rr}
              onChange={(e) => updateField('min_net_rr', Number(e.target.value))}
              className="w-full px-2.5 py-1.5 text-xs tabular-mono bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="rf-chg" className="block text-[11px] text-[#8b9bb4] mb-1">
              Max Charge / Risk (%, max 20)
            </label>
            <input
              id="rf-chg"
              type="number"
              min={5}
              max={20}
              step={1}
              value={formRisk.max_charge_to_risk_pct}
              onChange={(e) => updateField('max_charge_to_risk_pct', Number(e.target.value))}
              className="w-full px-2.5 py-1.5 text-xs tabular-mono bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="rf-provider" className="block text-[11px] text-[#8b9bb4] mb-1">
              Market Data Feed
            </label>
            <select
              id="rf-provider"
              value={selectedProvider}
              onChange={(e) => {
                setSaveNotice(null);
                setProviderDraft(e.target.value);
              }}
              className="w-full px-2.5 py-1.5 text-xs bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
            >
              <option value="auto">Auto (Fyers → Yahoo)</option>
              <option value="fyers">Fyers v3</option>
              <option value="yahoo">Yahoo Finance</option>
            </select>
          </div>

          <div>
            <label htmlFor="rf-neb" className="block text-[11px] text-[#8b9bb4] mb-1">
              No Entry Before (IST)
            </label>
            <input
              id="rf-neb"
              type="text"
              value={formRisk.no_entry_before}
              onChange={(e) => updateField('no_entry_before', e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs tabular-mono bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="rf-nea" className="block text-[11px] text-[#8b9bb4] mb-1">
              No Entry After (IST)
            </label>
            <input
              id="rf-nea"
              type="text"
              value={formRisk.no_entry_after}
              onChange={(e) => updateField('no_entry_after', e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs tabular-mono bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label htmlFor="rf-cas" className="block text-[11px] text-[#8b9bb4] mb-1">
              CAS Flat-By (IST)
            </label>
            <input
              id="rf-cas"
              type="text"
              value={formRisk.cas_flat_by}
              onChange={(e) => updateField('cas_flat_by', e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs tabular-mono bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] focus:outline-none focus:border-sky-500"
            />
          </div>
        </div>

        {saveNotice && (
          <div
            className={`px-3 py-2 text-xs rounded border ${
              saveNotice.ok
                ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300'
                : 'bg-red-500/10 border-red-500/40 text-red-300'
            }`}
          >
            {saveNotice.text}
          </div>
        )}
      </form>

      {/* RIGHT: Masked Integration Status */}
      <section className="bg-[#0c111c] border border-[#1c2536] rounded-md p-3.5 flex flex-col gap-3">
        <div className="pb-2 border-b border-[#1c2536]">
          <h2 className="text-sm font-semibold text-[#f1f5f9]">Integration Status (Masked)</h2>
          <p className="text-xs text-[#8b9bb4]">
            Secrets are managed server-side and returned masked by /api/settings.
          </p>
        </div>

        {settingsQuery.isLoading ? (
          <div className="text-xs text-[#8b9bb4] tabular-mono">Loading /api/settings…</div>
        ) : settingsQuery.isError ? (
          <div className="text-xs text-red-400">
            Could not fetch /api/settings: {(settingsQuery.error as Error).message}
          </div>
        ) : integ ? (
          <div className="divide-y divide-[#151d2b] text-xs">
            <div className="py-2.5 flex items-start justify-between gap-3">
              <div>
                <div className="font-semibold text-[#f1f5f9]">Zerodha Kite</div>
                <div className="text-[11px] tabular-mono text-[#8b9bb4] mt-0.5">
                  Key: {integ.kite.api_key || 'Not set'} · Token: {integ.kite.access_token || 'Not set'}
                </div>
              </div>
              <span
                className={`text-[11px] font-semibold whitespace-nowrap ${
                  integ.kite.configured ? 'text-emerald-400' : 'text-[#64748b]'
                }`}
              >
                {integ.kite.configured ? 'Configured' : 'Unconfigured'}
              </span>
            </div>

            <div className="py-2.5 flex items-start justify-between gap-3">
              <div>
                <div className="font-semibold text-[#f1f5f9]">Fyers API v3 (Market Data)</div>
                <div className="text-[11px] tabular-mono text-[#8b9bb4] mt-0.5">
                  App: {integ.fyers.app_id || 'Not set'} · Token: {integ.fyers.access_token || 'Not set'}
                </div>
              </div>
              <span
                className={`text-[11px] font-semibold whitespace-nowrap ${
                  integ.fyers.configured ? 'text-emerald-400' : 'text-[#64748b]'
                }`}
              >
                {integ.fyers.configured ? 'Configured' : 'Fallback Active'}
              </span>
            </div>

            <div className="py-2.5 flex items-start justify-between gap-3">
              <div>
                <div className="font-semibold text-[#f1f5f9]">Snipy Zero IP (Static IPv6 Orders)</div>
                <div className="text-[11px] tabular-mono text-[#8b9bb4] mt-0.5">
                  IPv6: {integ.zero_ip?.ipv6 || 'Not set'} · Key: {integ.zero_ip?.api_key || 'Not set'}
                </div>
                <div className="text-[11px] tabular-mono text-[#64748b]">
                  Proxy: {integ.zero_ip?.proxy_url || 'https://zeroip.snipy.in:8443'}
                </div>
              </div>
              <span
                className={`text-[11px] font-semibold whitespace-nowrap ${
                  integ.zero_ip?.active
                    ? 'text-emerald-400'
                    : integ.zero_ip?.configured
                      ? 'text-amber-300'
                      : 'text-[#64748b]'
                }`}
              >
                {integ.zero_ip?.active
                  ? 'Active'
                  : integ.zero_ip?.configured
                    ? 'Disabled'
                    : 'Not Set'}
              </span>
            </div>

            <div className="py-2.5 flex items-start justify-between gap-3">
              <div>
                <div className="font-semibold text-[#f1f5f9]">Gemini Narrative ({integ.gemini.model})</div>
                <div className="text-[11px] tabular-mono text-[#8b9bb4] mt-0.5">
                  Key: {integ.gemini.api_key || 'Not set'}
                </div>
              </div>
              <span
                className={`text-[11px] font-semibold whitespace-nowrap ${
                  integ.gemini.configured ? 'text-emerald-400' : 'text-[#64748b]'
                }`}
              >
                {integ.gemini.configured ? 'Configured' : 'Quant Fallback'}
              </span>
            </div>

            <div className="py-2.5 flex items-start justify-between gap-3">
              <div>
                <div className="font-semibold text-[#f1f5f9]">SEBI Algo Compliance</div>
                <div className="text-[11px] tabular-mono text-[#8b9bb4] mt-0.5">
                  Strategy ID: {integ.compliance?.strategy_id || 'Not set'}
                </div>
              </div>
              <span
                className={`text-[11px] font-semibold whitespace-nowrap ${
                  integ.compliance?.self_certified ? 'text-emerald-400' : 'text-amber-300'
                }`}
              >
                {integ.compliance?.self_certified ? 'Self-Certified' : 'Pending'}
              </span>
            </div>
          </div>
        ) : null}
      </section>
      </div>
    </div>
  );
}
