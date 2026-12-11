import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import type { AuditLogEntry } from '../api/types';
import { PaperComparisonPanel } from '../components/PaperComparisonPanel';

interface AuditScreenProps {
  logs: AuditLogEntry[];
}

const LEVEL_FILTERS = ['ALL', 'TRADE', 'EXIT', 'RISK', 'INFO', 'WARN', 'ERROR', 'CRITICAL'] as const;

function levelStyle(level: string): { row: string; label: string } {
  switch (level.toUpperCase()) {
    case 'CRITICAL':
      return { row: 'bg-red-500/12 text-red-200', label: 'text-red-400 font-bold' };
    case 'ERROR':
      return { row: 'bg-red-500/[0.06] text-red-200', label: 'text-red-400 font-semibold' };
    case 'WARN':
      return { row: 'bg-amber-500/[0.06] text-amber-100', label: 'text-amber-400 font-semibold' };
    case 'TRADE':
      return { row: 'bg-emerald-500/[0.06] text-[#e8eef7]', label: 'text-emerald-400 font-semibold' };
    case 'EXIT':
      return { row: 'bg-sky-500/[0.05] text-[#e8eef7]', label: 'text-sky-400 font-semibold' };
    case 'RISK':
      return { row: 'bg-cyan-500/[0.05] text-[#e8eef7]', label: 'text-cyan-300 font-semibold' };
    default:
      return { row: 'text-[#cbd5e1]', label: 'text-[#8b9bb4] font-medium' };
  }
}

export function AuditScreen({ logs }: AuditScreenProps) {
  const [selectedLevel, setSelectedLevel] = useState<(typeof LEVEL_FILTERS)[number]>('ALL');
  const [search, setSearch] = useState('');

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((entry) => {
      if (selectedLevel !== 'ALL' && entry.level.toUpperCase() !== selectedLevel) {
        return false;
      }
      if (q && !entry.message.toLowerCase().includes(q) && !entry.time.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [logs, selectedLevel, search]);

  return (
    <div className="flex flex-col gap-3">
      <PaperComparisonPanel />

      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 bg-[#0c111c] border border-[#1c2536] rounded-md">
        <div>
          <h1 className="text-sm font-semibold text-[#f1f5f9]">Execution &amp; Risk Audit Log</h1>
          <p className="text-xs text-[#8b9bb4] tabular-mono">
            Showing {filteredLogs.length} of {logs.length} event(s) · Colour-coded by severity level
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-[#64748b] absolute left-2.5 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search audit events"
              aria-label="Search audit log"
              className="w-44 pl-7 pr-2.5 py-1 text-xs bg-[#070a10] border border-[#243044] rounded text-[#e8eef7] placeholder:text-[#64748b] focus:outline-none focus:border-sky-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {LEVEL_FILTERS.map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => setSelectedLevel(lvl)}
                className={`px-2 py-1 text-[11px] tabular-mono rounded transition-colors cursor-pointer ${
                  selectedLevel === lvl
                    ? 'bg-[#1a2538] text-[#f1f5f9] border border-[#32435e] font-semibold'
                    : 'text-[#8b9bb4] hover:text-[#e8eef7] border border-transparent'
                }`}
              >
                {lvl}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Scrollable Log Surface */}
      <div className="bg-[#090d16] border border-[#1c2536] rounded-md h-[calc(100vh-220px)] min-h-[380px] overflow-y-auto">
        {filteredLogs.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#64748b]">
            No audit events match the active filter.
          </div>
        ) : (
          <div className="divide-y divide-[#131b29] tabular-mono text-xs">
            {filteredLogs.map((entry, idx) => {
              const style = levelStyle(entry.level);
              return (
                <div
                  key={`${entry.time}-${entry.level}-${idx}`}
                  className={`flex items-baseline gap-3 px-3 py-2 ${style.row}`}
                >
                  <span className="text-[#64748b] shrink-0 w-16">{entry.time}</span>
                  <span className={`shrink-0 w-18 ${style.label}`}>{entry.level.toUpperCase()}</span>
                  <span className="font-sans text-xs break-words flex-1">{entry.message}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
