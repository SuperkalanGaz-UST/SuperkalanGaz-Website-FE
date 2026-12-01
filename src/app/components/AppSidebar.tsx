'use client';

import { ComponentType, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useAccount } from '../contexts/AccountContext';
import { ROLE_LABELS } from '../lib/auth';
import { staffScreenPath } from '../lib/staffRoutes';

export interface SidebarNavLeaf {
  label: string;
  id: string;
  icon?: ComponentType<{ className?: string }>;
}

export interface SidebarNavEntry {
  icon: ComponentType<{ className?: string }>;
  label: string;
  /** Present on plain links; absent on category groups. */
  id?: string;
  children?: SidebarNavLeaf[];
}

interface AppSidebarProps {
  entries: SidebarNavEntry[];
  activeScreen: string;
  onNavigate: (screen: string) => void;
  compactSpacing?: boolean;
}

/**
 * Shared sidebar shell for all staff personas. Role wrappers supply only the
 * destinations their persona may access; the shell owns the consistent
 * expanded/minimized presentation.
 */
export function AppSidebar({ entries, activeScreen, onNavigate, compactSpacing }: AppSidebarProps) {
  const [isExpanded, setIsExpanded] = useState(true);
  const account = useAccount();
  const navigationLabel = `${ROLE_LABELS[account.role]} navigation`;

  return (
    <div
      className={`relative h-screen shrink-0 transition-[width] duration-150 ease-out ${
        isExpanded ? 'w-72' : 'w-24'
      } ${account.role === 'branch-manager' ? 'bm-sidebar' : ''}`}
    >
      <aside
        className="flex h-full w-full flex-col overflow-hidden bg-[#007BC1] text-white"
        aria-label={navigationLabel}
      >
        <div
          className="relative h-32 shrink-0"
          role="img"
          aria-label="Superkalan Gaz"
        >
          <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
            <Image
              src="/superkalan-gaz.png"
              alt=""
              aria-hidden="true"
              width={80}
              height={57}
              loading="eager"
              className={`object-contain transition-opacity duration-100 ${
                isExpanded ? 'opacity-0' : 'opacity-100'
              }`}
              style={{ filter: 'brightness(0) invert(1)', width: 'auto', height: 'auto' }}
            />
          </div>
          <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
            <Image
              src="/superkalan-gaz.png"
              alt=""
              aria-hidden="true"
              width={160}
              height={115}
              loading="eager"
              className={`object-contain transition-opacity duration-100 ${
                isExpanded ? 'opacity-100' : 'opacity-0'
              }`}
              style={{ filter: 'brightness(0) invert(1)', width: 'auto', height: 'auto' }}
            />
          </div>
        </div>

        {isExpanded ? (
          <nav
            className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 scrollbar-hide"
            aria-label="Expanded navigation"
          >
            {entries.map((entry) => {
              if (entry.id) {
                const isActive = activeScreen === entry.id;
                const href = staffScreenPath(account.role, entry.id);
                if (!href) return null;
                return (
                  <Link
                    key={entry.id}
                    href={href}
                    onNavigate={(event) => {
                      event.preventDefault();
                      onNavigate(entry.id!);
                    }}
                    aria-current={isActive ? 'page' : undefined}
                    className={`mb-1 flex ${compactSpacing ? 'h-[42px]' : 'h-11'} w-full items-center gap-3 rounded-lg px-3 text-left text-[13px] font-medium text-white transition-colors ${
                      isActive ? 'bg-white/15' : 'hover:bg-white/10'
                    }`}
                  >
                    <entry.icon className="h-[18px] w-[18px] shrink-0" />
                    <span>{entry.label}</span>
                  </Link>
                );
              }

              return (
                <section key={entry.label} className={compactSpacing ? 'mt-[14px]' : 'mt-4'} aria-label={entry.label}>
                  <h2 className={`px-3 ${compactSpacing ? 'pb-1' : 'pb-1.5'} text-[11px] font-medium uppercase tracking-wide text-white/60`}>
                    {entry.label}
                  </h2>
                  {entry.children?.map((child) => {
                    const isActive = activeScreen === child.id;
                    const href = staffScreenPath(account.role, child.id);
                    if (!href) return null;
                    return (
                      <Link
                        key={child.id}
                        href={href}
                        onNavigate={(event) => {
                          event.preventDefault();
                          onNavigate(child.id);
                        }}
                        aria-current={isActive ? 'page' : undefined}
                        className={`mb-0.5 flex ${compactSpacing ? 'h-[38px]' : 'h-10'} w-full items-center gap-3 rounded-lg px-3 text-left text-[13px] font-medium text-white transition-colors ${
                          isActive ? 'bg-white/15' : 'hover:bg-white/10'
                        }`}
                      >
                        {child.icon && <child.icon className="h-[18px] w-[18px] shrink-0" />}
                        <span>{child.label}</span>
                      </Link>
                    );
                  })}
                </section>
              );
            })}
          </nav>
        ) : (
          <nav
            className="min-h-0 flex-1 overflow-y-auto px-3 pb-4 scrollbar-hide"
            aria-label="Compact navigation"
          >
            <div className="flex flex-col items-center justify-start gap-1">
              {entries
                .flatMap((entry): (SidebarNavLeaf | SidebarNavEntry)[] => (entry.children ? entry.children : [entry]))
                .map((item) => {
                  if (!item.icon || !item.id) return null;
                  const href = staffScreenPath(account.role, item.id);
                  if (!href) return null;
                  const isActive = activeScreen === item.id;
                  const Icon = item.icon;

                  return (
                    <Link
                      key={item.id || item.label}
                      href={href}
                      onNavigate={(event) => {
                        event.preventDefault();
                        onNavigate(item.id!);
                      }}
                      aria-label={item.label}
                      aria-current={isActive ? 'page' : undefined}
                      title={item.label}
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors ${
                        isActive ? 'bg-white/15 text-white' : 'text-white/95 hover:bg-white/10'
                      }`}
                    >
                      <Icon className="h-[18px] w-[18px] shrink-0" />
                    </Link>
                  );
                })}
            </div>
          </nav>
        )}

      </aside>

      <button
        type="button"
        onClick={() => setIsExpanded((expanded) => !expanded)}
        className="absolute right-0 top-8 z-20 flex h-9 w-9 translate-x-1/2 items-center justify-center rounded-lg border border-gray-200 bg-white text-[#007BC1] shadow-sm transition-colors hover:bg-blue-50"
        aria-label={isExpanded ? 'Minimize sidebar' : 'Expand sidebar'}
        aria-expanded={isExpanded}
        title={isExpanded ? 'Minimize sidebar' : 'Expand sidebar'}
      >
        {isExpanded ? <ChevronLeft className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
      </button>
    </div>
  );
}
