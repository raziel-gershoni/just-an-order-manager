'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import { useApi } from '@/hooks/useApi';
import { useT } from '@/hooks/useLang';
import { useToast } from '@/hooks/useToast';
import { Button } from '@/components/ui/Button';
import { TextArea } from '@/components/ui/Input';
import {
  MAX_BREAD_STEPS,
  MAX_PURPOSE_LENGTH,
  MAX_STEP_LENGTH,
  draftToSave,
  type BreadStep,
  type BreadStepsError,
} from '@/lib/bread-steps';
import { stripControlChars } from '@/lib/text-checks';
import { friendlyError } from '@/lib/utils';
import { SectionCard } from '../SectionCard';

/**
 * Wrapping, auto-growing text boxes that never hold a line break. field-sizing
 * grows the box with its text (rows is the floor for WebViews without it); the
 * section is mounted while closed, so a script measuring the height would read 0.
 */
const ONE_LINE_FIELD = { fieldSizing: 'content', resize: 'none' } as const;

/** Enter would add a line break; onChange strips those too, this just ends the edit. */
function endOnEnter(e: React.KeyboardEvent<HTMLTextAreaElement>) {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  e.currentTarget.blur();
}

function errorText(t: (key: string) => string, error: BreadStepsError): string {
  if (error.code === 'too_many') {
    return t('catalog.steps_err_too_many').replace('{max}', String(MAX_BREAD_STEPS));
  }
  const key = {
    blank: 'catalog.steps_err_blank',
    too_long: 'catalog.steps_err_too_long',
    control: 'catalog.steps_err_control',
  }[error.code];
  return t(key).replace('{n}', String(error.index + 1));
}

/** The "don't forget" steps of a bread: what to do, and why it matters. */
export function StepsSection({
  groupId,
  typeId,
  open,
  onToggle,
  steps,
  onSaved,
  onDirtyChange,
}: {
  groupId: number;
  typeId: number;
  open: boolean;
  onToggle: () => void;
  steps: BreadStep[];
  onSaved: (steps: BreadStep[]) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { apiFetch } = useApi();
  const t = useT();
  const toast = useToast();

  const [draft, setDraft] = useState<BreadStep[]>(steps);
  const [saving, setSaving] = useState(false);

  useEffect(() => setDraft(steps), [steps]);

  const dirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(steps),
    [draft, steps]
  );
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  const edit = (i: number, patch: Partial<BreadStep>) =>
    setDraft((prev) => prev.map((row, j) => (j === i ? { ...row, ...patch } : row)));

  const move = (i: number, by: -1 | 1) =>
    setDraft((prev) => {
      const j = i + by;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  async function save() {
    const checked = draftToSave(draft);
    if (!checked.ok) {
      toast.error(errorText(t, checked.error));
      return;
    }
    setSaving(true);
    try {
      const reply = await apiFetch<{ steps: BreadStep[] }>(
        `/groups/${groupId}/bread-types/${typeId}/steps`,
        { method: 'PUT', body: JSON.stringify({ steps: checked.steps }) }
      );
      onSaved(reply.steps);
      toast.success(t('catalog.saved'));
    } catch (e) {
      toast.error(friendlyError(e, t('catalog.save_failed')));
    } finally {
      setSaving(false);
    }
  }

  const summary =
    steps.length === 0
      ? undefined
      : steps.length === 1
        ? t('catalog.steps_count_one')
        : t('catalog.steps_count').replace('{n}', String(steps.length));

  return (
    <SectionCard
      title={t('catalog.steps_title')}
      summary={summary}
      open={open}
      onToggle={onToggle}
      dirty={dirty}
      saving={saving}
      onSave={save}
    >
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">{t('catalog.steps_hint')}</p>

        {draft.map((row, i) => (
          <div key={i} className="flex items-start gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <TextArea
                className="text-base font-medium text-foreground"
                value={row.step}
                rows={2}
                maxLength={MAX_STEP_LENGTH}
                placeholder={t('catalog.steps_step_ph')}
                aria-label={t('catalog.steps_step_ph')}
                style={ONE_LINE_FIELD}
                onKeyDown={endOnEnter}
                onChange={(e) => edit(i, { step: stripControlChars(e.target.value) })}
              />
              <TextArea
                className="text-base text-muted-foreground"
                value={row.purpose}
                rows={2}
                maxLength={MAX_PURPOSE_LENGTH}
                placeholder={t('catalog.steps_purpose_ph')}
                aria-label={t('catalog.steps_purpose_ph')}
                style={ONE_LINE_FIELD}
                onKeyDown={endOnEnter}
                onChange={(e) => edit(i, { purpose: stripControlChars(e.target.value) })}
              />
            </div>
            <div className="flex shrink-0 flex-col items-center">
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-9"
                aria-label={t('catalog.steps_up')}
                disabled={i === 0}
                onClick={() => move(i, -1)}
              >
                <ChevronUp className="h-4 w-4" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-9"
                aria-label={t('catalog.steps_down')}
                disabled={i === draft.length - 1}
                onClick={() => move(i, 1)}
              >
                <ChevronDown className="h-4 w-4" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="mt-3 h-9 w-9 text-destructive hover:bg-destructive/10"
                aria-label={t('catalog.steps_delete')}
                onClick={() => setDraft((prev) => prev.filter((_, j) => j !== i))}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
        ))}

        <Button
          variant="outline"
          size="sm"
          disabled={draft.length >= MAX_BREAD_STEPS}
          onClick={() => setDraft((prev) => [...prev, { step: '', purpose: '' }])}
        >
          <Plus className="h-4 w-4" />
          {t('catalog.steps_add')}
        </Button>
      </div>
    </SectionCard>
  );
}
