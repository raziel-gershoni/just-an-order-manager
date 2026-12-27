'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useApi } from '@/hooks/useApi';
import { useGroup, type GroupRole } from '@/hooks/useGroup';
import { useT } from '@/hooks/useLang';
import { useToast } from '@/hooks/useToast';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { LoadError } from '@/components/ui/LoadError';
import { friendlyError } from '@/lib/utils';

interface InviteInfo { groupName: string; role: string; status: string }

export default function JoinPage() {
  const { code } = useParams<{ code: string }>();
  const { apiFetch } = useApi();
  const { activeGroupId, setActiveGroupId, setActiveGroupRole } = useGroup();
  const router = useRouter();
  const t = useT();
  const toast = useToast();
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setLoading(true);
    setLoadFailed(false);
    apiFetch<{ invite: InviteInfo }>(`/invites/${code}`)
      .then((d) => setInvite(d.invite))
      .catch((e) => {
        // A wrong or deleted code is a 404 and reads as an invalid invite; anything else is a failed load.
        if ((e as { status?: number }).status === 404) {
          console.warn(`[join] invite ${code} not found`);
          return;
        }
        console.error(`[join] loading invite ${code} failed:`, e);
        setLoadFailed(true);
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, attempt]);

  async function respond(action: 'accept' | 'decline') {
    setActing(true);
    try {
      const res = await apiFetch<{ action: string; groupId?: number; role?: GroupRole }>(`/invites/${code}`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      // The app loaded its businesses once, on start, so someone who had none
      // would land on the invite-only screen. Open the business they just
      // joined, as a reload would (their only one).
      if (res.action === 'accepted' && res.groupId && !activeGroupId) {
        setActiveGroupId(res.groupId);
        setActiveGroupRole(res.role ?? null);
      }
      router.push('/miniapp');
    } catch (e) {
      toast.error(friendlyError(e, t('join.failed')));
    } finally {
      setActing(false);
    }
  }

  if (loading) {
    return (
      <>
        <PageHeader title={t('join.title')} back={false} />
        <div className="p-4 space-y-4">
          <Card className="space-y-3">
            <div className="h-5 w-3/4 mx-auto rounded bg-muted animate-pulse" />
            <div className="h-4 w-1/2 mx-auto rounded bg-muted animate-pulse" />
          </Card>
          <div className="flex gap-3">
            <div className="flex-1 h-11 rounded-lg bg-muted animate-pulse" />
            <div className="flex-1 h-11 rounded-lg bg-muted animate-pulse" />
          </div>
        </div>
      </>
    );
  }

  if (loadFailed) {
    return (
      <>
        <PageHeader title={t('join.title')} back={false} />
        <LoadError onRetry={() => setAttempt((n) => n + 1)} />
      </>
    );
  }

  if (!invite || invite.status !== 'pending') {
    return (
      <>
        <PageHeader title={t('join.title')} back={false} />
        <div className="p-4 text-center">{t('join.invalid')}</div>
      </>
    );
  }

  return (
    <>
      <PageHeader title={t('join.title')} back={false} />
      <div className="p-4 space-y-4 animate-fade-in">
        <Card className="text-center">
          <p className="text-lg mb-2">
            {t('join.join_group')} <strong>{invite.groupName}</strong>
          </p>
          <p className="opacity-60">{t('join.as_role')} {t(`role.${invite.role}`)}</p>
        </Card>

        <div className="flex gap-3">
          <Button className="flex-1" disabled={acting} onClick={() => respond('accept')}>
            {acting ? '...' : t('join.accept')}
          </Button>
          <Button variant="secondary" className="flex-1" disabled={acting} onClick={() => respond('decline')}>
            {t('join.decline')}
          </Button>
        </div>
      </div>
    </>
  );
}
