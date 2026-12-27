'use client';

import { useState } from 'react';
import { useApi } from '@/hooks/useApi';
import { useT } from '@/hooks/useLang';
import { useBackButton } from '@/hooks/useBackButton';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { friendlyError } from '@/lib/utils';
import { localPhoneDisplay } from '@/lib/phone-links';

/** Bottom sheet: save the chat's number as a customer. The name starts as WhatsApp's profile name. */
export function SaveCustomerSheet({
  phone,
  profileName,
  onClose,
  onSaved,
}: {
  /** The chat's number as bare digits (972…). */
  phone: string;
  profileName: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { apiFetch } = useApi();
  const [name, setName] = useState(profileName ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const t = useT();
  useBackButton(onClose);
  const shown = localPhoneDisplay(phone) ?? `+${phone}`;

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await apiFetch('/customers', { method: 'POST', body: JSON.stringify({ name: name.trim(), phone: shown }) });
      onSaved();
      onClose();
    } catch (err) {
      console.error('[wa-chats] save customer failed:', err);
      setError(friendlyError(err, t('chats.save_failed')));
      setSaving(false);
    }
  }
  return (
    <SaveCustomerSheetView name={name} onName={setName} shown={shown} saving={saving} error={error} onSave={save} onClose={onClose} />
  );
}

/** The sheet's looks, without its data. */
export function SaveCustomerSheetView({
  name,
  onName,
  shown,
  saving,
  error,
  onSave,
  onClose,
}: {
  name: string;
  onName: (v: string) => void;
  shown: string;
  saving: boolean;
  error: string | null;
  onSave: () => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <div className="kb-lift fixed inset-0 z-50 flex items-end justify-center bg-black/40" onClick={onClose}>
      <div
        className="w-full max-w-md space-y-4 rounded-t-2xl bg-card p-5 pb-[calc(1.25rem+var(--safe-bottom))]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={t('chats.save_title')}
      >
        <h3 className="font-semibold">{t('chats.save_title')}</h3>
        <Input id="save-customer-name" label={t('chats.save_name')} value={name} onChange={(e) => onName(e.target.value)} autoComplete="off" />
        <div>
          <div className="mb-1 text-sm font-medium text-muted-foreground">{t('chats.save_number')}</div>
          <div className="text-base tabular-nums"><span dir="ltr">{shown}</span></div>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button className="min-h-[44px] flex-1" disabled={name.trim() === ''} loading={saving} onClick={onSave}>
            {t('chats.save_submit')}
          </Button>
          <Button variant="outline" className="min-h-[44px]" onClick={onClose}>
            {t('form.cancel')}
          </Button>
        </div>
      </div>
    </div>
  );
}
