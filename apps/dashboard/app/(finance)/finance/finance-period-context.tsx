'use client';

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { EXECUTIVE_MONTHS } from '@/lib/finance-intelligence/executive-overview';

export type FinancePeriodFilters = {
  company: string;
  year: string;
  period: string;
  currency: string;
};

type FinancePeriodContextValue = {
  filters: FinancePeriodFilters;
  setFilters: (patch: Partial<FinancePeriodFilters>) => void;
  refreshToken: number;
  requestRefresh: () => void;
  years: string[];
  months: readonly string[];
};

const FinancePeriodContext = createContext<FinancePeriodContextValue | null>(null);

const lagosClock = () => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Lagos',
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(new Date()).map((part) => [part.type, part.value]),
  );
  const month = Number(parts.month);
  return { year: String(parts.year), month, period: EXECUTIVE_MONTHS[month - 1] || 'January' };
};

export function FinancePeriodProvider({ children }: { children: ReactNode }) {
  const clock = lagosClock();
  const [filters, setFiltersState] = useState<FinancePeriodFilters>({
    company: 'Dorman Long Nigeria Ltd',
    year: clock.year,
    period: clock.period,
    currency: 'NGN',
  });
  const [refreshToken, setRefreshToken] = useState(0);
  const years = [0, 1, 2].map((offset) => String(Number(clock.year) - offset));
  const months = EXECUTIVE_MONTHS.filter((_, index) => filters.year !== clock.year || index < clock.month);
  const value = useMemo<FinancePeriodContextValue>(() => ({
    filters,
    setFilters: (patch) => setFiltersState((current) => ({ ...current, ...patch })),
    refreshToken,
    requestRefresh: () => setRefreshToken((current) => current + 1),
    years,
    months,
  }), [filters, months, refreshToken, years]);
  return <FinancePeriodContext.Provider value={value}>{children}</FinancePeriodContext.Provider>;
}

export function useFinancePeriod() {
  const value = useContext(FinancePeriodContext);
  if (!value) {
    throw new Error('Finance period controls are unavailable.');
  }
  return value;
}
