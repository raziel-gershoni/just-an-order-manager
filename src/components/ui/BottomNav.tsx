'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { type LucideIcon, Home, ClipboardList, Users, Settings, Truck, MessagesSquare } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useGroup } from '@/hooks/useGroup';
import { useApi } from '@/hooks/useApi';
import { useT } from '@/hooks/useLang';

const defaultTabs = [
  { href: '/miniapp', label: 'home', icon: Home },
  { href: '/miniapp/orders', label: 'orders', icon: ClipboardList },
  { href: '/miniapp/customers', label: 'customers', icon: Users },
  { href: '/miniapp/settings', label: 'settings', icon: Settings },
] as const;

// Owners and managers also have the WhatsApp conversations, before settings.
const staffTabs = [
  defaultTabs[0],
  defaultTabs[1],
  defaultTabs[2],
  { href: '/miniapp/chats', label: 'chats', icon: MessagesSquare },
  defaultTabs[3],
] as const;

// Drivers only see the deliveries surface.
const driverTabs = [
  { href: '/miniapp/deliveries', label: 'deliveries', icon: Truck },
] as const;

export type TabKey = 'home' | 'orders' | 'customers' | 'settings' | 'deliveries' | 'chats';

export function BottomNav({ labels }: { labels: Record<TabKey, string> }) {
  const pathname = usePathname();
  const { activeGroupRole, activeGroupId } = useGroup();
  const { apiFetch } = useApi();
  const isStaff = activeGroupRole === 'owner' || activeGroupRole === 'manager';
  const tabs = activeGroupRole === 'driver' ? driverTabs : isStaff ? staffTabs : defaultTabs;
  // The count belongs to one bakery: it is kept with that bakery's id and read only for it.
  const [counted, setCounted] = useState<{ groupId: number | null; count: number }>({ groupId: null, count: 0 });
  const waiting = counted.groupId === activeGroupId ? counted.count : 0;

  // The count of chats waiting for an answer: read on mount and whenever the
  // page changes (no timer); a failed read leaves the number as it was. Only owners and managers may read it, so a baker
  // or driver never makes the request.
  useEffect(() => {
    if (!isStaff || !activeGroupId) return;
    let alive = true;
    apiFetch<{ count: number }>('/chats/waiting-count')
      .then((d) => {
        if (alive) setCounted({ groupId: activeGroupId, count: d.count });
      })
      .catch((err) => {
        // A failed read keeps the last count for this bakery (a 401 is the login running out: logged, nothing more).
        console.error('[wa-chats] waiting count failed:', (err as { status?: number })?.status ?? '', err);
      });
    return () => {
      alive = false;
    };
    // apiFetch is a new function every render; its inputs are the group and the login.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStaff, pathname, activeGroupId]);

  return <BottomNavBar tabs={tabs} labels={labels} waiting={waiting} pathname={pathname} />;
}

export function BottomNavBar({
  tabs,
  labels,
  waiting,
  pathname,
}: {
  tabs: readonly { href: string; label: string; icon: LucideIcon }[];
  labels: Record<TabKey, string>;
  waiting: number;
  pathname: string;
}) {
  const t = useT();
  function isActive(href: string) {
    if (href === '/miniapp') return pathname === '/miniapp';
    return pathname.startsWith(href);
  }

  return (
    <nav data-bottom-nav className="fixed bottom-0 left-0 right-0 z-40 border-t border-dashed border-border bg-card/80 backdrop-blur-md pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)]">
      <div className="flex items-center justify-around h-14">
        {tabs.map((tab) => {
          const active = isActive(tab.href);
          const Icon = tab.icon;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              className={cn(
                'relative flex min-w-0 flex-col items-center gap-0.5 py-1.5 text-xs transition-colors rounded-lg',
                tabs.length > 4 ? 'flex-1 px-1' : 'px-3',
                active ? 'text-primary font-medium' : 'text-muted-foreground'
              )}
            >
              {active && (
                <span className="absolute -top-px left-1/2 -translate-x-1/2 h-[3px] w-7 rounded-b-full bg-primary" />
              )}
              <span className="relative">
                <Icon className={cn('h-5 w-5', active && 'stroke-[2.5]')} />
                {tab.label === 'chats' && waiting > 0 && (
                  <>
                    <span className="sr-only">{t('chats.waiting_count').replace('{count}', String(waiting))}</span>
                    <span
                      aria-hidden="true"
                      dir="ltr"
                      className="absolute -top-2 -end-2 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-primary px-[3px] text-[9px] font-semibold leading-none tabular-nums text-primary-foreground ring-2 ring-card"
                    >
                      {waiting > 99 ? '99+' : waiting}
                    </span>
                  </>
                )}
              </span>
              <span className="whitespace-nowrap">{labels[tab.label as TabKey]}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
