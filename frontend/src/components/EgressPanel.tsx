import { AlertOctagon, AlertTriangle, CheckCircle2, Globe } from 'lucide-react';
import type { AuditLogEntry, EgressStatus, StaticIpState } from '../api/types';

interface EgressPanelProps {
  egress?: EgressStatus | null;
  staticIp?: StaticIpState | null;
  auditLog?: AuditLogEntry[];
  demoMode: boolean;
}

function inferFamily(address: string | null, explicitFamily?: 4 | 6 | null): 'IPv4' | 'IPv6' | 'Unknown' {
  if (explicitFamily === 4) return 'IPv4';
  if (explicitFamily === 6) return 'IPv6';
  if (!address) return 'Unknown';
  if (address.includes(':')) return 'IPv6';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return 'IPv4';
  return 'Unknown';
}

export function EgressPanel({ egress, staticIp, auditLog = [], demoMode }: EgressPanelProps) {
  const configuredIp = staticIp?.ipv6?.trim() || null;
  const exitAddress = egress?.address || configuredIp || null;
  const family = inferFamily(exitAddress, egress?.family);

  const auditMismatch = auditLog.find((entry) =>
    /egress family mismatch|whitelist.*mismatch/i.test(entry.message)
  );

  let whitelistState: 'matched' | 'mismatch' | 'unverified';
  let whitelistLabel: string;

  if (egress?.matches_whitelist === true) {
    whitelistState = 'matched';
    whitelistLabel = egress.whitelist_ip
      ? `MATCHED (${egress.whitelist_ip})`
      : 'MATCHED WHITELIST';
  } else if (egress?.matches_whitelist === false || auditMismatch) {
    whitelistState = 'mismatch';
    whitelistLabel = egress?.whitelist_ip
      ? `MISMATCH (expected ${egress.whitelist_ip})`
      : 'MISMATCH FLAGGED IN AUDIT';
  } else {
    whitelistState = 'unverified';
    whitelistLabel = 'UNVERIFIED — /api/egress not exposed';
  }

  return (
    <div
      aria-label="Order Egress Status"
      className="bg-[#090d16] border-b border-[#1c2536] px-3 py-1.5 text-[11px] flex flex-wrap items-center justify-between gap-x-4 gap-y-1"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-mono min-w-0">
        <span className="inline-flex items-center gap-1.5 text-[#8b9bb4] font-semibold">
          <Globe className="w-3.5 h-3.5 text-[#64748b] shrink-0" />
          <span>Egress</span>
        </span>

        <span className="text-[#cbd5e1] truncate">
          Exit:{' '}
          <strong className="text-[#f1f5f9]">
            {exitAddress || 'Direct / unexposed'}
          </strong>
          {!egress?.address && configuredIp && !staticIp?.active ? ' (proxy inactive)' : ''}
        </span>

        <span className="text-[#2c3a52]" aria-hidden="true">
          ·
        </span>

        <span className="text-[#cbd5e1]">
          Family: <strong className="text-[#f1f5f9]">{family}</strong>
        </span>

        <span className="text-[#2c3a52]" aria-hidden="true">
          ·
        </span>

        {whitelistState === 'matched' && (
          <span className="inline-flex items-center gap-1 font-semibold text-emerald-400">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>Whitelist: {whitelistLabel}</span>
          </span>
        )}

        {whitelistState === 'mismatch' && (
          <span className="inline-flex items-center gap-1 font-semibold text-red-400">
            <AlertOctagon className="w-3.5 h-3.5 shrink-0" />
            <span>Whitelist: {whitelistLabel}</span>
          </span>
        )}

        {whitelistState === 'unverified' && (
          <span className="inline-flex items-center gap-1 font-medium text-amber-300">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>Whitelist: {whitelistLabel}</span>
          </span>
        )}
      </div>

      {/* No dead controls: disabled with explicit reason when /api/egress does not exist on backend */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          disabled
          title="Disabled: Express backend does not expose a GET /api/egress verification endpoint."
          className="px-2 py-0.5 text-[11px] font-medium rounded border border-[#1c2536] bg-[#0c111c] text-[#64748b] cursor-not-allowed whitespace-nowrap"
        >
          Probe Egress {demoMode ? '(Demo fixture)' : '(No /api/egress)'}
        </button>
      </div>
    </div>
  );
}
