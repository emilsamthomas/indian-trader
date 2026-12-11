import { useQuery } from '@tanstack/react-query';
import { RefreshCw, ShieldCheck, ShieldOff } from 'lucide-react';
import { quantApi } from '../api/client';
import type { PaperLedgerArmSummary } from '../api/types';

function formatInr(value: number): string {
  return `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

function ArmCard({ arm }: { arm: PaperLedgerArmSummary }) {
  const isGateOn = arm.arm === 'gate_on';
  return (
    <div className="bg-[#070a10] border border-[#1c2536] rounded-md p-3 flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          {isGateOn ? (
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <ShieldOff className="w-4 h-4 text-sky-400 shrink-0" />
          )}
          <span className="text-xs font-semibold text-[#f1f5f9]">{arm.label}</span>
        </div>
        <span
          className={`px-1.5 py-0.5 text-[10px] tabular-mono rounded border ${
            arm.integrity_ok
              ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
              : 'bg-red-500/10 text-red-300 border-red-500/30'
          }`}
        >
          seq #{arm.last_seq} {arm.integrity_ok ? 'OK' : 'ERR'}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 text-[11px] tabular-mono">
        <div className="bg-[#0c111c] border border-[#1c2536] rounded px-2 py-1.5">
          <div className="text-[10px] text-[#8b9bb4]">Deployed</div>
          <div className="text-[#f1f5f9] font-semibold">{formatInr(arm.deployed_inr)}</div>
        </div>
        <div className="bg-[#0c111c] border border-[#1c2536] rounded px-2 py-1.5">
          <div className="text-[10px] text-[#8b9bb4]">Cash ({arm.cash_pct}%)</div>
          <div className="text-[#f1f5f9] font-semibold">{formatInr(arm.cash_reserve_inr)}</div>
        </div>
        <div className="bg-[#0c111c] border border-[#1c2536] rounded px-2 py-1.5">
          <div className="text-[10px] text-[#8b9bb4]">Eff. Bets</div>
          <div className="text-[#f1f5f9] font-semibold">{arm.effective_independent_bets.toFixed(2)}</div>
        </div>
      </div>

      <div className="text-[11px] text-[#8b9bb4] tabular-mono flex items-center justify-between">
        <span>Latest: {arm.last_event_type || 'UNINITIALIZED'}</span>
        <span>As of: {arm.as_of_date || '-'}</span>
      </div>

      {arm.positions.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-[11px] tabular-mono border-collapse">
            <thead>
              <tr className="text-left text-[#64748b] border-b border-[#1c2536]">
                <th className="py-1 pr-2 font-medium">Symbol</th>
                <th className="py-1 px-2 font-medium text-right">Qty</th>
                <th className="py-1 px-2 font-medium text-right">Price</th>
                <th className="py-1 pl-2 font-medium text-right">Notional</th>
              </tr>
            </thead>
            <tbody>
              {arm.positions.map((pos) => (
                <tr key={pos.symbol} className="border-b border-[#131b2b] text-[#e8eef7]">
                  <td className="py-1 pr-2 font-semibold">{pos.symbol}</td>
                  <td className="py-1 px-2 text-right">{pos.qty}</td>
                  <td className="py-1 px-2 text-right">{formatInr(pos.price_inr)}</td>
                  <td className="py-1 pl-2 text-right">{formatInr(pos.notional_inr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded px-2.5 py-2 tabular-mono">
          100% Cash (no active positions)
        </div>
      )}
    </div>
  );
}

export function PaperComparisonPanel() {
  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['paper-comparison'],
    queryFn: () => quantApi.getPaperComparison(),
    refetchInterval: 30_000,
    retry: 1,
  });

  return (
    <div className="bg-[#0c111c] border border-[#1c2536] rounded-md p-3 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[#f1f5f9]">
            Concurrent Paper Ledgers: Gate ON vs. Gate OFF ({formatInr(data?.notional_inr ?? 300000)} / K={data?.top_k ?? 4})
          </h2>
          <p className="text-xs text-[#8b9bb4] tabular-mono">
            Frozen engine {data?.tag ?? 'paper-v1-k4-3l'} ({data?.frozen_engine_ok ? 'SHA-256 verified' : 'unverified'})
            {data?.market_gate
              ? ` | 200-DMA Gate: ${data.market_gate.on ? 'ON' : 'OFF'} (${data.market_gate.distance_pct >= 0 ? '+' : ''}${data.market_gate.distance_pct}%)`
              : ''}
            {data ? ` | Divergent signals: ${data.divergent_signals}/${data.shared_signal_dates}` : ''}
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            void refetch();
          }}
          disabled={isFetching}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs bg-[#131b2b] hover:bg-[#1a2538] border border-[#243044] rounded text-[#e8eef7] cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {isLoading && (
        <div className="text-xs text-[#8b9bb4] tabular-mono py-2">Loading concurrent paper ledgers...</div>
      )}

      {isError && (
        <div className="text-xs text-amber-300 tabular-mono py-2">
          Paper ledger comparison API unavailable (start local server to inspect ledgers).
        </div>
      )}

      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <ArmCard arm={data.gate_on} />
          <ArmCard arm={data.gate_off} />
        </div>
      )}
    </div>
  );
}
