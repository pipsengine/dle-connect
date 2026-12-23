'use client';

import Image from 'next/image';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { useState } from 'react';
import {
  CheckCircle2,
  Clock,
  FileStack,
  FileUp,
  Files,
  Hourglass,
  LayoutDashboard,
  Lock,
  Mail,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  PenLine,
  ScrollText,
  Upload,
  X,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { documentPageForPath, type DocumentPageKey } from '@/lib/auth/document-portal-access';
import { EnterpriseHomeButton } from '@/components/layout/enterprise-home-button';
import { EnterpriseUserProfile } from '@hris/components/layout/enterprise-user-profile';
import { useViewportRailCollapsed } from '@/lib/use-viewport-sidebar';
import { DocumentNotifications } from './components/ModuleBar';
import { EmptyState } from './components/ui';
import { useDocumentControl } from './lib/store';

const NAV: { href: string; label: string; icon: LucideIcon; page: DocumentPageKey }[] = [
  { href: '/document-management/dashboard', label: 'Dashboard', icon: LayoutDashboard, page: 'dashboard' },
  { href: '/document-management/documents', label: 'All documents', icon: FileStack, page: 'documents' },
  { href: '/document-management/upload', label: 'Upload', icon: FileUp, page: 'upload' },
  { href: '/document-management/my-uploads', label: 'My uploads', icon: Upload, page: 'myUploads' },
  { href: '/document-management/pending-my-approval', label: 'Pending my approval', icon: Clock, page: 'pending' },
  { href: '/document-management/awaiting-approval', label: 'Awaiting approval', icon: Hourglass, page: 'awaiting' },
  { href: '/document-management/completed', label: 'Completed', icon: CheckCircle2, page: 'completed' },
  { href: '/document-management/rejected', label: 'Rejected', icon: XCircle, page: 'rejected' },
  { href: '/document-management/signatures', label: 'Signatures', icon: PenLine, page: 'signatures' },
  { href: '/document-management/email-outbox', label: 'Email outbox', icon: Mail, page: 'emailOutbox' },
  { href: '/document-management/audit-log', label: 'Audit log', icon: ScrollText, page: 'audit' },
];

function activeItem(pathname: string, href: string) {
  if (href === '/document-management/dashboard') return pathname === href || pathname === '/document-management';
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function DocumentPortalShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { loadError, user, access } = useDocumentControl();
  const nav = NAV.filter((item) => !access || access[item.page]);
  const page = documentPageForPath(pathname);
  const allowed = !access || !page || (page === 'record' ? access.enter : access[page]);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [railCollapsed, setRailCollapsed] = useViewportRailCollapsed();
  const widthClass = railCollapsed ? 'w-[72px]' : 'w-[278px]';
  const contentPad = railCollapsed ? 'lg:pl-[72px]' : 'lg:pl-[278px]';

  const NavBody = (
    <>
      <div className="border-b border-slate-200 px-3.5 py-4">
        <div className={`relative ${railCollapsed ? 'mx-auto h-9 w-9' : 'h-[52px] w-full max-w-[220px]'}`}>
          <Image src="/brand/dorman-long-logo.png" alt="Dorman Long Engineering Limited" fill sizes="220px" className="object-contain object-left" priority />
        </div>
        {!railCollapsed ? (
          <>
            <p className="mt-4 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-500">Documents</p>
            <p className="mt-1 text-[13px] font-semibold leading-snug text-slate-800">Document Management</p>
          </>
        ) : null}
      </div>
      <nav className="flex-1 space-y-1 overflow-y-auto px-2.5 py-3">
        {nav.map((item) => {
          const active = activeItem(pathname, item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              title={railCollapsed ? item.label : undefined}
              onClick={() => setMobileOpen(false)}
              className={`flex h-11 items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition ${
                active
                  ? 'border-l-[3px] border-slate-800 bg-slate-100 font-semibold text-slate-900'
                  : 'border-l-[3px] border-transparent font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <item.icon className="h-[18px] w-[18px] shrink-0" strokeWidth={2} />
              {!railCollapsed ? <span className="min-w-0 flex-1 truncate">{item.label}</span> : null}
            </Link>
          );
        })}
      </nav>
      <div className="border-t border-slate-200 px-3 py-3">
        {!railCollapsed ? (
          <div className="rounded-2xl border border-slate-200 bg-gradient-to-br from-white to-slate-50 p-4">
            <div className="mb-2 flex items-center gap-2 text-[11px] font-bold tracking-wide text-slate-700">
              <Files className="h-4 w-4" />
              CONTROLLED RECORDS
            </div>
            <p className="text-[11px] leading-relaxed text-slate-600">Upload, route, approve and sign documents. Records are stored in DLE Enterprise.</p>
          </div>
        ) : (
          <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-lg bg-slate-100 text-slate-700" title="Document Management">
            <Files className="h-4 w-4" />
          </div>
        )}
      </div>
    </>
  );

  return (
    <div className="flex min-h-dvh min-w-0 overflow-x-clip bg-[#f8fafb] text-slate-900" data-document-portal>
      <aside className={`fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-slate-200 bg-white transition-[width] duration-200 lg:flex ${widthClass}`}>
        <div className="flex justify-end px-2 pt-2">
          <button
            type="button"
            onClick={() => setRailCollapsed((value) => !value)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            title={railCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {railCollapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </button>
        </div>
        {NavBody}
      </aside>

      {mobileOpen ? (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button type="button" className="absolute inset-0 bg-slate-950/40" aria-label="Close menu" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-[min(288px,calc(100vw-2.5rem))] max-w-[85vw] flex-col bg-white shadow-xl">
            <div className="flex justify-end p-2">
              <button type="button" onClick={() => setMobileOpen(false)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100">
                <X className="h-5 w-5" />
              </button>
            </div>
            {NavBody}
          </aside>
        </div>
      ) : null}

      <div className={`flex min-w-0 flex-1 flex-col ${contentPad}`}>
        <header className="sticky top-0 z-20 flex min-h-[72px] flex-wrap items-center gap-3 border-b border-slate-200 bg-white px-4 py-3 sm:min-h-[92px] sm:px-6 lg:px-8">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 lg:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="flex min-w-0 flex-1 items-center gap-4">
            <div className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white sm:flex">
              <Files className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-xs font-bold tracking-[0.18em] text-slate-500">DOCUMENT MANAGEMENT</p>
              <h1 className="truncate text-base font-semibold text-slate-950">Controlled documents and approvals</h1>
            </div>
          </div>
          <div className="ml-auto flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-3">
            <EnterpriseHomeButton />
            <DocumentNotifications />
            <EnterpriseUserProfile
              context="enterprise"
              name={user.name || undefined}
              role={user.designation || undefined}
              employeeCode={user.id.startsWith('user:') ? undefined : user.id || undefined}
              department={user.department || undefined}
              profileHref="/"
            />
          </div>
        </header>
        <main className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-5 py-6 lg:px-8 xl:px-10">
          <div className="mx-auto max-w-[1440px]">
            {loadError ? (
              <div className="rounded-2xl border border-red-200 bg-white p-8">
                <h2 className="text-lg font-semibold text-slate-900">Document Management could not open DLE Enterprise</h2>
                <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">{loadError}</p>
              </div>
            ) : allowed ? (
              children
            ) : (
              <EmptyState icon={<Lock className="h-6 w-6" />} title="This page is not available to you" description="An administrator can grant it from Access Control. You still see the documents your role and profile allow." />
            )}
          </div>
        </main>
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-5 py-4 text-xs text-slate-500 sm:px-8">
          <p>© {new Date().getFullYear()} Dorman Long DLE Connect. All rights reserved.</p>
          <span>Document Management · DLE Enterprise</span>
        </footer>
      </div>
    </div>
  );
}
