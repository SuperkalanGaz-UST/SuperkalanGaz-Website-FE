import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationProps {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  size?: 'default' | 'large';
}

export function Pagination({ currentPage, totalPages, onPageChange, size = 'default' }: PaginationProps) {
  const getPageNumbers = () => {
    const pages = [];
    const maxVisible = 3;

    let startPage = Math.max(1, currentPage - 1);
    let endPage = Math.min(totalPages, startPage + maxVisible - 1);

    if (endPage - startPage < maxVisible - 1) {
      startPage = Math.max(1, endPage - maxVisible + 1);
    }

    for (let i = startPage; i <= endPage; i++) {
      pages.push(i);
    }

    return pages;
  };

  const arrowSize = size === 'large' ? 'w-[1.35rem] h-[1.35rem] grid place-items-center' : 'p-0.5';
  const pageSize = size === 'large' ? 'w-[1.8rem] h-[1.8rem]' : 'w-6 h-6';

  return (
    <nav aria-label="Pagination" className="flex items-center justify-center gap-0.5">
      <button
        aria-label="Previous page"
        onClick={() => onPageChange(currentPage - 1)}
        disabled={currentPage === 1}
        className={`${arrowSize} hover:bg-gray-100 rounded disabled:opacity-30 disabled:cursor-not-allowed transition-colors`}
      >
        <ChevronLeft className="w-3.5 h-3.5 text-gray-700" />
      </button>

      {getPageNumbers().map((pageNum) => (
        <button
          key={pageNum}
          aria-current={pageNum === currentPage ? 'page' : undefined}
          onClick={() => onPageChange(pageNum)}
          className={`${pageSize} rounded-full text-xs font-medium transition-colors ${
            pageNum === currentPage
              ? 'bg-[#007BC1] text-white'
              : 'text-gray-700 hover:bg-gray-100'
          }`}
        >
          {pageNum}
        </button>
      ))}

      <button
        aria-label="Next page"
        onClick={() => onPageChange(currentPage + 1)}
        disabled={currentPage === totalPages}
        className={`${arrowSize} hover:bg-gray-100 rounded disabled:opacity-30 disabled:cursor-not-allowed transition-colors`}
      >
        <ChevronRight className="w-3.5 h-3.5 text-gray-700" />
      </button>
    </nav>
  );
}
