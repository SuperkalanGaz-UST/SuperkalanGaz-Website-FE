'use client';

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Header } from './Header';
import { Pagination } from './Pagination';
import { ArrowLeft, RefreshCw, Search } from 'lucide-react';
import { fetchJson } from '../../lib/api';
import { useBranch } from '../contexts/BranchContext';
import { RatingRow, RatingStars, formatDate } from './CSATSatisfaction';
import { ReportFilterDropdown } from './ReportFilterDropdown';
import { FeedbackResolutionDetails, type FeedbackResolutionFields } from '../../components/FeedbackResolutionDetails';

interface IncidentRow extends FeedbackResolutionFields {
  id: string;
  customer_name: string | null;
  customer_id: string | null;
  service_request_id: string | null;
  description: string;
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  resolved_at: string | null;
}

const INCIDENT_STATUS_LABEL = {
  open: 'Open', in_progress: 'In Progress', resolved: 'Resolved', closed: 'Closed',
};

export function ComplaintLogFull({ onBack }: { onBack: () => void }) {
  const { selectedBranchId } = useBranch();

  const queryClient = useQueryClient();
  const [currentPage, setCurrentPage] = useState(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState('all');
  const [view, setView] = useState<'ratings' | 'incidents'>('ratings');

  const ITEMS_PER_PAGE = 10;

  const ratings = useQuery({
    queryKey: ['csat-ratings-low', selectedBranchId],
    queryFn: () => fetchJson<{ ratings: RatingRow[] }>(`/csat/ratings?resolution=all&maxStars=3&branchId=${encodeURIComponent(selectedBranchId!)}`),
    enabled: !!selectedBranchId && view === 'ratings',
    staleTime: 30_000,
  });
  const incidents = useQuery({
    queryKey: ['csat-incidents', selectedBranchId],
    queryFn: () => fetchJson<{ incidents: IncidentRow[] }>(`/csat/incidents?status=all&branchId=${encodeURIComponent(selectedBranchId!)}`),
    enabled: !!selectedBranchId && view === 'incidents',
    staleTime: 30_000,
  });
  const activeQuery = view === 'ratings' ? ratings : incidents;
  const loading = activeQuery.isLoading;
  const error = activeQuery.error ? 'Failed to load complaints. Please refresh.' : null;

  const filteredData = useMemo(() => {
    const rows = view === 'ratings'
      ? (ratings.data?.ratings ?? []).map((row) => ({ ...row, status: row.resolution_status }))
      : (incidents.data?.incidents ?? []).map((row) => ({
          ...row, status: INCIDENT_STATUS_LABEL[row.status], stars: null, comment: row.description,
        }));
    return rows.filter((row) => {
      const matchesStatus =
        filterStatus === 'all' ||
        row.status.toLowerCase() === filterStatus;
      const q = searchQuery.toLowerCase();
      const matchesSearch =
        !q ||
        (row.customer_name ?? '').toLowerCase().includes(q) ||
        (row.comment ?? '').toLowerCase().includes(q);
      return matchesStatus && matchesSearch;
    });
  }, [view, ratings.data, incidents.data, searchQuery, filterStatus]);

  const totalPages = Math.ceil(filteredData.length / ITEMS_PER_PAGE);
  const currentData = filteredData.slice(
    (currentPage - 1) * ITEMS_PER_PAGE,
    currentPage * ITEMS_PER_PAGE,
  );

  const hasFilters = searchQuery || filterStatus !== 'all';
  const clearFilters = () => {
    setSearchQuery('');
    setFilterStatus('all');
    setCurrentPage(1);
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div style={{ position: 'static' }} className="pt-4">
        <Header title="Complaint Log" />
      </div>

      <div className="p-8">
        <button
          onClick={onBack}
          className="flex items-center gap-2 text-sm text-[#007BC1] hover:text-[#005a8f] mb-6 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>

        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
          {/* Filters */}
          <div className="flex flex-wrap gap-3 mb-6 items-center">
            <ReportFilterDropdown
              label="Feedback type"
              value={view}
              onChange={(value) => { setView(value === 'incidents' ? 'incidents' : 'ratings'); clearFilters(); }}
              options={[{ value: 'ratings', label: 'Low ratings' }, { value: 'incidents', label: 'Incidents' }]}
            />
            <div className="flex-1 min-w-[180px] relative">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search customer or description…"
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); setCurrentPage(1); }}
                className="w-full pl-9 pr-4 py-2 border border-gray-200 rounded-lg text-sm outline-none focus:ring-2 focus:ring-[#007BC1]"
              />
            </div>
            <ReportFilterDropdown
              label="Filter complaint status"
              value={filterStatus}
              onChange={(value) => { setFilterStatus(value); setCurrentPage(1); }}
              options={[
                { value: 'all', label: 'All Statuses' }, { value: 'open', label: 'Open' }, { value: 'resolved', label: 'Resolved' },
                ...(view === 'incidents' ? [{ value: 'in progress', label: 'In Progress' }, { value: 'closed', label: 'Closed' }] : []),
              ]}
            />
            {hasFilters && (
              <button
                onClick={clearFilters}
                className="text-sm text-[#007BC1] hover:text-[#005a8f] transition-colors whitespace-nowrap"
              >
                Clear filters
              </button>
            )}
            <button
              onClick={() => void queryClient.invalidateQueries({ queryKey: [view === 'ratings' ? 'csat-ratings-low' : 'csat-incidents', selectedBranchId] })}
              disabled={loading}
              className="text-gray-400 hover:text-gray-600 transition-colors disabled:opacity-40 ml-auto"
              title="Refresh"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {error && <div className="text-sm text-red-500 mb-4">{error}</div>}

          <div className="overflow-x-auto">
            <table className="w-full" style={{ tableLayout: 'fixed' }}>
              <colgroup>
                <col style={{ width: '160px' }} />
                <col style={{ width: '130px' }} />
                <col style={{ width: '110px' }} />
                <col style={{ minWidth: '180px' }} />
                <col style={{ width: '110px' }} />
                <col style={{ width: '180px' }} />
                <col style={{ width: '110px' }} />
              </colgroup>
              <thead>
                <tr className="border-b border-gray-200">
                  <th className="text-left text-xs font-semibold text-gray-700 pb-3 px-2">Customer / ID</th>
                  <th className="text-left text-xs font-semibold text-gray-700 pb-3 px-2">Delivery ID</th>
                  <th className="text-left text-xs font-semibold text-gray-700 pb-3 px-2">Rating</th>
                  <th className="text-left text-xs font-semibold text-gray-700 pb-3 px-2">Complaint / Desc</th>
                  <th className="text-left text-xs font-semibold text-gray-700 pb-3 px-2">Status</th>
                  <th className="text-left text-xs font-semibold text-gray-700 pb-3 px-2">Resolution</th>
                  <th className="text-left text-xs font-semibold text-gray-700 pb-3 px-2">Resolved At</th>
                </tr>
              </thead>
              <tbody>
                {loading && (
                  <tr><td colSpan={7} className="py-10 text-center text-sm text-gray-400">Loading…</td></tr>
                )}
                {!loading && currentData.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-sm text-gray-400">
                      {hasFilters ? 'No complaints match the selected filters.' : 'No complaints on record.'}
                    </td>
                  </tr>
                )}
                {!loading && currentData.map((i) => (
                  <tr key={i.id} className={`border-b border-gray-100 ${i.status === 'Open' || i.status === 'In Progress' ? 'bg-red-50/40' : ''}`}>
                    <td className="py-4 px-2 whitespace-nowrap">
                      <div className="text-[13px] text-gray-900 font-medium">{i.customer_name ?? '—'}</div>
                      <div className="text-[11px] text-gray-500 font-mono" title={i.customer_id ?? undefined}>{i.customer_id?.split('-')[0]}</div>
                    </td>
                    <td className="py-4 px-2 text-[13px] text-gray-600 font-mono">
                      {i.service_request_id?.split('-')[0] ?? '—'}
                    </td>
                    <td className="py-4 px-2">{i.stars ? <RatingStars value={i.stars} /> : '—'}</td>
                    <td className="py-4 px-2 text-[13px] text-gray-600">
                      {i.comment ?? <span className="italic text-gray-400">No description</span>}
                    </td>
                    <td className="py-4 px-2">
                      <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-medium ${
                        i.status === 'Resolved' || i.status === 'Closed'
                          ? 'bg-green-100 text-green-700'
                          : 'bg-amber-100 text-amber-700'
                      }`}>
                        {i.status}
                      </span>
                    </td>
                    <td className="py-4 px-2 text-[13px] text-gray-600">
                       {i.resolution_note
                         ? <FeedbackResolutionDetails resolution={i} />
                         : <span className="italic text-gray-400">—</span>}
                    </td>
                    <td className="py-4 px-2 text-[13px] text-gray-500 whitespace-nowrap">
                      {formatDate(i.resolved_at || '')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="mt-6">
              <Pagination
                currentPage={currentPage}
                totalPages={totalPages}
                onPageChange={setCurrentPage}
              />
            </div>
          )}

          {!loading && (
            <div className="mt-3 text-xs text-gray-400 text-right">
              Showing {currentData.length} of {filteredData.length} complaint{filteredData.length !== 1 ? 's' : ''}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
