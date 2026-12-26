'use client';

import { useEffect, useState } from 'react';
import { useApi } from '@/hooks/useApi';
import { useToast } from '@/hooks/useToast';
import { useT } from '@/hooks/useLang';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { localPhoneDisplay } from '@/lib/phone-links';

/**
 * The number customers pay by Bit and PayBox. The new-order and weekly-order
 * WhatsApp messages show it (src/lib/customer-whatsapp.ts). `initial` is
 * undefined until the settings page has loaded; the field waits for it.
 */
export function PaymentPhoneCard({ groupId, initial }: { groupId: number; initial: string | null | undefined }) {
  const { apiFetch } = useApi();
  const toast = useToast();
  const t = useT();
  const [saved, setSaved] = useState<string>(initial ?? '');
  const [value, setValue] = useState<string>(initial ?? '');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setSaved(initial ?? '');
    setValue(initial ?? '');
  }, [initial]);

  const loaded = initial !== undefined;
  const changed = value.trim() !== saved;

  async function save() {
    // Bit and PayBox take Israeli numbers only; the server checks the same.
    if (value.trim() !== '' && !localPhoneDisplay(value)) {
      toast.error(t('payment_phone.invalid'));
      return;
    }
    setSaving(true);
    try {
      const { group } = await apiFetch<{ group: { paymentPhone: string | null } }>(`/groups/${groupId}`, {
        method: 'PATCH',
        body: JSON.stringify({ paymentPhone: value }),
      });
      setSaved(group.paymentPhone ?? '');
      setValue(group.paymentPhone ?? '');
      toast.success(t('settings.saved'));
    } catch (err) {
      console.error('[payment-phone] save failed:', err);
      toast.error(t('settings.save_failed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section>
      <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-wide mb-2">{t('payment_phone.title')}</h2>
      <Card className="space-y-3">
        <Input
          label={t('payment_phone.label')}
          type="tel"
          inputMode="tel"
          dir="ltr"
          maxLength={32}
          value={value}
          disabled={!loaded}
          onChange={(e) => setValue(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">{t('payment_phone.hint')}</p>
        <Button size="sm" loading={saving} disabled={!loaded || !changed} onClick={save}>
          {t('settings.save')}
        </Button>
      </Card>
    </section>
  );
}
