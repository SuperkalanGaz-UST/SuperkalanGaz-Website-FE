import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Header } from './Header';
import { KPICard } from './KPICard';
import { ShoppingCart, Truck, Star, Gift } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select';
import { fetchJson } from '../../lib/api';
import { useBranch } from '../contexts/BranchContext';
import { useBranchData } from '../hooks/useBranchData';
import {
  AreaChart, Area,
  XAxis, YAxis, Tooltip, ResponsiveContainer,
} from 'recharts';

const EARNINGS_PERIODS = [
  { value: 'today', label: 'Today' },
  { value: 'past-7-days', label: 'Past 7 Days' },
  { value: 'past-30-days', label: 'Past 30 Days' },
  { value: 'past-6-months', label: 'Past 6 Months' },
  { value: 'past-year', label: 'Past Year' },
  { value: 'all-time', label: 'All Time' },
];

const pesoTooltip = (v: number | string) => [`₱${Number(v).toLocaleString()}`, 'Earnings'];

/** Shared axis look: no grid, no axis/tick lines — minimalist per the design. */
const axisProps = {
  axisLine: false as const,
  tickLine: false as const,
  stroke: '#9ca3af',
};

export function Dashboard() {
  const branchData = useBranchData();
  const { selectedBranchId } = useBranch();
  const [earningsPeriod, setEarningsPeriod] = useState('today');
  const earnings = useQuery({
    queryKey: ['owner-earnings', selectedBranchId, earningsPeriod],
    queryFn: ({ signal }) => {
      const query = new URLSearchParams({ branchId: selectedBranchId!, period: earningsPeriod });
      return fetchJson<{ earnings: { label: string; earnings: number }[] }>(
        `/service-requests/reports/branch-owner-earnings?${query}`,
        { cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) },
      );
    },
    enabled: !!selectedBranchId,
    refetchInterval: 30_000,
    refetchOnWindowFocus: 'always',
  });
  const earningsData = earnings.data?.earnings ?? [];

  return (
    <div className="flex-1 overflow-y-auto">
      <Header title="Dashboard" />

      <div className="p-8">
        {branchData.error && <p role="alert" className="mb-4 text-sm text-red-600">{branchData.error}</p>}
        {/* KPI row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-6 mb-6">
          <KPICard
            title="Orders Today"
            value={branchData.ordersToday}
            icon={<ShoppingCart className="w-4 h-4 text-[#007BC1]" />}
            trend={branchData.trends.orders}
            tooltip={(
              <div className="flex flex-col gap-1">
                <span>{branchData.totalOrders} total orders this month</span>
                <span>{branchData.ordersLastMonth} orders in the same period last month</span>
              </div>
            )}
          />
          <KPICard
            title="Delivery Completion Rate"
            value={branchData.completionRate}
            icon={<Truck className="w-4 h-4 text-[#16A34A]" />}
            accentColor="#16A34A"
            trend={branchData.trends.completion}
            tooltip={(
              <div className="flex flex-col gap-1">
                <span>{branchData.completedDeliveries} completed deliveries</span>
                <span>{branchData.cancelledFailedDeliveries} cancelled/under review</span>
                <span>Completion rate excludes cancelled orders.</span>
                <span>{branchData.slaBreaches} SLA breaches</span>
              </div>
            )}
          />
          <KPICard
            title="Average CSAT Score"
            value={branchData.csatScore}
            icon={<Star className="w-4 h-4 text-[#f59e0b]" />}
            accentColor="#f59e0b"
            trend={undefined}
            tooltip={branchData.trends.csat
              ? <span>{branchData.trends.csat.text}</span>
              : <span>{branchData.csatScore === '—' && branchData.error ? 'CSAT data is unavailable.' : 'No ratings yet this month.'}</span>}
          />
          <KPICard
            title="Loyalty Claims This Month"
            value={branchData.loyaltyRedemptions}
            icon={<Gift className="w-4 h-4 text-[#9333EA]" />}
            accentColor="#9333EA"
            trend={branchData.trends.loyalty}
            tooltip={<span>Claims submitted this month, excluding rejected or cancelled claims.</span>}
          />
        </div>

        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h3 className="font-semibold text-gray-900">Earnings</h3>
            <Select value={earningsPeriod} onValueChange={setEarningsPeriod} disabled={!selectedBranchId}>
              <SelectTrigger aria-label="Earnings date range" className="w-40 rounded-lg border-gray-200 bg-white text-gray-900">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {EARNINGS_PERIODS.map(({ value, label }) => (
                  <SelectItem key={value} value={value}>{label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {!selectedBranchId || earnings.isPending || earnings.isError || !earningsData.length ? (
            <div className="flex h-[220px] flex-wrap items-center justify-center gap-2 text-sm text-gray-600" role={earnings.isError ? 'alert' : 'status'}>
              {!selectedBranchId ? 'Select a branch to view earnings.'
                : earnings.isPending ? 'Loading earnings…'
                  : earnings.isError ? (
                    <>
                      <span>Earnings are unavailable.</span>
                      <button type="button" onClick={() => void earnings.refetch()} className="text-[#007BC1] underline" disabled={earnings.isFetching}>
                        Try again
                      </button>
                    </>
                  ) : 'No earnings for this date range.'}
            </div>
          ) : (
            <ResponsiveContainer width="100%" height={220}>
              <AreaChart data={earningsData} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="earningsFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#007BC1" stopOpacity={0.25} />
                    <stop offset="100%" stopColor="#007BC1" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="label" {...axisProps} style={{ fontSize: '11px' }} tick={{ dy: 4 }} interval="preserveStartEnd" />
                <YAxis {...axisProps} style={{ fontSize: '11px' }} tickFormatter={(v) => `₱${(v / 1000).toFixed(1)}k`} width={52} />
                <Tooltip formatter={pesoTooltip} />
                <Area
                  type="monotone"
                  dataKey="earnings"
                  stroke="#007BC1"
                  strokeWidth={2}
                  fill="url(#earningsFill)"
                  dot={earningsData.length === 1}
                  activeDot={{ r: 4 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>
    </div>
  );
}
