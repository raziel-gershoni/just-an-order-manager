'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useT } from '@/hooks/useLang';

export type Occasion = 'shabbat' | 'week_start';

// Named as the customer sees them: הזמנה לשבת, הזמנה לתחילת השבוע.
const LABEL: Record<Occasion, string> = { shabbat: 'chats.tpl.order_invite_shabbat', week_start: 'chats.tpl.order_invite_week' };

/**
 * Past WhatsApp's 24-hour window only a ready invitation can go out, and it
 * costs money and reaches a customer, so a tap on one asks first. `optedOut`
 * disables both with the reason; `result` is what the last invitation did.
 */
export function ChatInviteBar({
  optedOut,
  neverWrote,
  sending,
  result,
  onSend,
  locked,
}: {
  optedOut: boolean;
  neverWrote: boolean;
  sending: Occasion | null;
  result: string | null;
  onSend: (occasion: Occasion) => void;
  /** The login ran out: the buttons are off and this line says why. */
  locked?: string | null;
}) {
  const t = useT();
  const [asking, setAsking] = useState<Occasion | null>(null);
  const occasions: Occasion[] = ['shabbat', 'week_start'];
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">{optedOut ? t('chats.invite_opted_out') : t(neverWrote ? 'chats.invite_why_never' : 'chats.invite_why')}</p>
      {asking ? (
        <div className="space-y-2 rounded-lg border border-border bg-muted/50 p-3" role="alertdialog" aria-label={t('chats.invite_send')}>
          <p className="text-sm">{t('chats.invite_confirm').replace('{occasion}', t(LABEL[asking]))}</p>
          <div className="flex gap-2">
            <Button
              className="min-h-[44px] flex-1"
              loading={sending !== null}
              onClick={() => {
                onSend(asking);
                setAsking(null);
              }}
            >
              {t('chats.invite_send')}
            </Button>
            <Button variant="outline" className="min-h-[44px]" onClick={() => setAsking(null)}>
              {t('form.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          {occasions.map((o) => (
            <Button
              key={o}
              variant="outline"
              className="min-h-[44px] flex-1"
              disabled={optedOut || sending !== null || !!locked}
              loading={sending === o}
              onClick={() => setAsking(o)}
            >
              {t(LABEL[o])}
            </Button>
          ))}
        </div>
      )}
      {locked && (
        <p role="status" className="text-xs text-destructive">
          {locked}
        </p>
      )}
      {!locked && result && (
        <p role="status" className="text-xs text-muted-foreground">
          {result}
        </p>
      )}
    </div>
  );
}
