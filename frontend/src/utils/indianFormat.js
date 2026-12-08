export function formatINR(value, decimals = 2) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '—';
  }
  const num = Number(value);
  const neg = num < 0;
  const [wholeRaw, frac] = Math.abs(num).toFixed(decimals).split('.');
  let whole = wholeRaw;
  if (whole.length > 3) {
    const tail = whole.slice(-3);
    const head = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    whole = `${head},${tail}`;
  }
  return `${neg ? '-' : ''}₹${whole}${decimals > 0 ? `.${frac}` : ''}`;
}

export function formatNumberIN(value, decimals = 2) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '—';
  }
  return formatINR(value, decimals).replace('₹', '');
}

export function formatPct(value, decimals = 2) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return '—';
  }
  const n = Number(value);
  return `${n >= 0 ? '+' : ''}${n.toFixed(decimals)}%`;
}

export async function apiFetch(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.detail || data.error || `HTTP ${res.status}`);
  }
  return data;
}
