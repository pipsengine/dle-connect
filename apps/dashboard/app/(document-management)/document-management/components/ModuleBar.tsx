'use client';

import { Bell, CheckCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { timeAgo } from '../lib/meta';
import { useDocumentControl } from '../lib/store';
import { cx } from './ui';

export function DocumentNotifications() {
  const { state, user, markRead, markAllRead } = useDocumentControl();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const mine = (state?.notifications ?? []).filter((item) => item.userId.toLowerCase() === user.id.toLowerCase());
  const unread = mine.filter((item) => !item.read).length;

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="relative inline-flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 hover:bg-slate-50"
        aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
        aria-expanded={open}
      >
        <Bell className="h-4 w-4" />
        {unread > 0 ? (
          <span className="absolute right-1.5 top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
            {unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="absolute right-0 z-40 mt-2 w-[min(92vw,380px)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <p className="font-semibold text-slate-900">Notifications</p>
            {unread > 0 ? (
              <button type="button" onClick={markAllRead} className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700">
                <CheckCheck className="h-3.5 w-3.5" /> Mark all read
              </button>
            ) : null}
          </div>
          <ul className="max-h-96 overflow-y-auto">
            {mine.length === 0 ? <li className="px-4 py-8 text-center text-sm text-slate-500">No notifications.</li> : null}
            {mine.slice(0, 30).map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => {
                    markRead(item.id);
                    setOpen(false);
                    router.push(`/document-management/documents/${item.docId}`);
                  }}
                  className={cx('flex w-full gap-3 px-4 py-3 text-left hover:bg-slate-50', !item.read && 'bg-blue-50/40')}
                >
                  <span className={cx('mt-1.5 h-2 w-2 shrink-0 rounded-full', item.read ? 'bg-transparent' : 'bg-blue-500')} />
                  <span className="min-w-0">
                    <span className="block text-sm text-slate-700">{item.message}</span>
                    <span className="text-xs text-slate-400">{timeAgo(item.at)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
