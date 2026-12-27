'use client';

import { useEffect, useState } from 'react';
import { useApi } from '@/hooks/useApi';
import { useGroup } from '@/hooks/useGroup';
import { useT, useLang } from '@/hooks/useLang';
import { useBackButton, useGoBack } from '@/hooks/useBackButton';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { DatePicker } from '@/components/ui/DatePicker';
import { EmptyState } from '@/components/ui/EmptyState';
import {
  ChevronLeft,
  ChevronRight,
  ChefHat,
  AlertTriangle,
  ChevronDown,
} from 'lucide-react';
import Link from 'next/link';
import { format, addDays, parseISO } from 'date-fns';
import { groupByKind, type IngredientKind } from '@/lib/recipe';
import { formatDateRelative } from '@/lib/date-utils';
import { cn } from '@/lib/utils';

interface ScaledIngredient {
  name: string;
  kind: IngredientKind;
  grams: number;
  pctOfFlour: number;
  sortOrder: number;
}
interface ScaledRecipe {
  ingredients: ScaledIngredient[];
  totalFlourGrams: number;
  totalDoughGrams: number;
  finishedGrams: number;
}
interface BySize {
  sizeId: number | null;
  sizeName: string | null;
  qty: number;
  finishedGrams: number | null;
  scaled: ScaledRecipe | null;
}
interface ByType {
  breadTypeId: number;
  name: string;
  totalLoaves: number;
  totalFinishedGrams: number;
  hasRecipe: boolean;
  recipe: ScaledRecipe | null;
  bySize: BySize[];
}
interface BakerData {
  date: string;
  today: string;
  asap: { name: string; loaves: number }[];
  byType: ByType[];
  unconfigured: { breadTypeId: number; name: string; reason: 'no_recipe' | 'size_missing_weight' }[];
}

function formatGrams(g: number): string {
  return `${Math.round(g)}ג`;
}

function ingredientLine(i: ScaledIngredient): string {
  return `${i.name} ${formatGrams(i.grams)} (${i.pctOfFlour.toFixed(0)}%)`;
}

export default function BakerPage() {
  const { apiFetch } = useApi();
  const { activeGroupId } = useGroup();
  const t = useT();
  // Opened from settings and has no tab of its own.
  useBackButton(useGoBack());
  const lang = useLang();

  const [date, setDate] = useState<string | null>(null);
  const [data, setData] = useState<BakerData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [expandedSizeBreakdown, setExpandedSizeBreakdown] = useState<Set<number>>(new Set());

  function load() {
    if (!activeGroupId) return;
    setLoading(true);
    setError(false);
    apiFetch<BakerData>(`/baker${date ? `?date=${date}` : ''}`)
      .then((d) => {
        setData(d);
        setError(false);
      })
      .catch((err) => {
        console.error('[baker] load failed:', err);
        setData(null);
        setError(true);
      })
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGroupId, date]);

  const shownDate = data?.date ?? data?.today ?? null;

  function shiftDate(days: number) {
    if (!shownDate) return;
    setDate(format(addDays(parseISO(shownDate), days), 'yyyy-MM-dd'));
  }

  function toggleBreakdown(typeId: number) {
    setExpandedSizeBreakdown((prev) => {
      const next = new Set(prev);
      if (next.has(typeId)) next.delete(typeId);
      else next.add(typeId);
      return next;
    });
  }

  return (
    <div className="p-5 space-y-5 animate-fade-in">
      <div className="flex items-center gap-2">
        <ChefHat className="h-5 w-5 text-primary" />
        <h1 className="text-xl font-bold tracking-tight">{t('baker.title')}</h1>
      </div>

      {/* Date picker */}
      <Card>
        <div className="space-y-2">
          <div className="flex items-center justify-center gap-2">
            {shownDate && (
              <span className="text-base font-medium">{formatDateRelative(shownDate, lang)}</span>
            )}
            {data && data.date !== data.today && (
              <button
                onClick={() => setDate(null)}
                className="rounded-full bg-primary/10 px-3 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/20"
              >
                {t('dash.today')}
              </button>
            )}
          </div>
          <div className="flex items-center justify-between gap-2">
            <Button size="icon" variant="outline" onClick={() => shiftDate(-1)}>
              <ChevronRight className="h-4 w-4" />
            </Button>
            <DatePicker value={shownDate ?? ''} onChange={setDate} bare className="flex-1" />
            <Button size="icon" variant="outline" onClick={() => shiftDate(1)}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </Card>

      {loading && (
        <div className="space-y-3">
          <div className="h-32 rounded-xl bg-muted animate-pulse" />
          <div className="h-32 rounded-xl bg-muted animate-pulse" />
        </div>
      )}

      {!loading && error && (
        <Card className="border-destructive/30 bg-destructive/10">
          <div className="flex flex-col items-center gap-3 py-4 text-center">
            <AlertTriangle className="h-8 w-8 text-destructive" />
            <div className="font-medium text-destructive">שגיאה בטעינת הנתונים</div>
            <Button variant="outline" loading={loading} onClick={() => load()}>
              נסה שוב
            </Button>
          </div>
        </Card>
      )}

      {!loading && !error && data && data.asap.length > 0 && (
        <Card className="space-y-2">
          <div>
            <div className="font-semibold">{t('delivery.asap')}</div>
            <div className="text-xs text-muted-foreground">{t('baker.asap_hint')}</div>
          </div>
          {data.asap.map((a) => (
            <div key={a.name} className="text-sm flex justify-between gap-3">
              <span>{a.name}</span>
              <span className="text-muted-foreground tabular-nums">
                {a.loaves} {t('baker.loaves')}
              </span>
            </div>
          ))}
        </Card>
      )}

      {!loading && !error && data && data.byType.length === 0 && (
        <EmptyState icon={ChefHat} title={t('baker.no_orders')} />
      )}

      {!loading && !error && data && data.byType.length > 0 && (
        <div className="space-y-3">
          {data.byType.map((typ) => (
            <Card key={typ.breadTypeId} className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-semibold">{typ.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {typ.totalLoaves} {t('baker.loaves')} ·{' '}
                    {t('baker.expected_finished')}: {formatGrams(typ.totalFinishedGrams)}
                  </div>
                </div>
              </div>

              {typ.hasRecipe && typ.recipe ? (
                <>
                  <div className="border-t border-border pt-3 space-y-2">
                    {groupByKind(typ.recipe.ingredients).map((g) => (
                      <div key={g.kind} className="space-y-0.5">
                        <div className="text-[10px] uppercase tracking-wide text-muted-foreground/70">
                          {t(`settings.kind_${g.kind}`)}
                        </div>
                        {g.items.map((i, idx) => (
                          <div key={idx} className="text-sm flex justify-between gap-3">
                            <span>{i.name}</span>
                            <span className="text-muted-foreground tabular-nums">
                              {formatGrams(i.grams)}
                              <span className="text-xs ms-1 opacity-60">({i.pctOfFlour.toFixed(0)}%)</span>
                            </span>
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                  <div className="border-t border-border pt-2 text-xs text-muted-foreground flex justify-between gap-2 flex-wrap">
                    <span>
                      {t('baker.total_flour')}: <span className="text-foreground font-medium tabular-nums">{formatGrams(typ.recipe.totalFlourGrams)}</span>
                    </span>
                    <span>
                      {t('baker.total_dough')}: <span className="text-foreground font-medium tabular-nums">{formatGrams(typ.recipe.totalDoughGrams)}</span>
                    </span>
                  </div>

                  {typ.bySize.length > 1 && (
                    <div className="border-t border-border pt-2">
                      <button
                        onClick={() => toggleBreakdown(typ.breadTypeId)}
                        className="flex min-h-11 w-full items-center justify-between gap-2 text-sm font-medium text-primary"
                      >
                        <span>{t('baker.by_size')}</span>
                        <ChevronDown
                          className={cn(
                            'h-4 w-4 transition-transform',
                            expandedSizeBreakdown.has(typ.breadTypeId) && 'rotate-180'
                          )}
                        />
                      </button>
                      {expandedSizeBreakdown.has(typ.breadTypeId) && (
                        <div className="mt-2 space-y-2 animate-slide-down">
                          {typ.bySize.map((s, idx) => (
                            <div key={idx} className="text-xs bg-muted/50 rounded-md p-2">
                              <div className="font-medium">
                                {s.sizeName ?? '—'} × {s.qty}
                              </div>
                              {s.scaled ? (
                                <div className="text-muted-foreground mt-1">
                                  {s.scaled.ingredients.map(ingredientLine).join(' · ')}
                                </div>
                              ) : (
                                <div className="text-muted-foreground mt-1">
                                  {t('baker.unconfigured_recipe')}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="border-t border-border pt-3 text-xs text-muted-foreground">
                  {t('baker.unconfigured_recipe')} —{' '}
                  <Link href="/miniapp/settings/catalog" className="text-primary hover:underline">
                    {t('settings.title')}
                  </Link>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      {!loading && !error && data && data.unconfigured.length > 0 && (
        <Card className="border-warning/30 bg-warning/10">
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 text-warning mt-0.5 flex-shrink-0" />
            <div className="text-xs space-y-1">
              <div className="font-medium text-warning">דרושה הגדרת מתכון</div>
              {data.unconfigured.map((u) => (
                <div key={u.breadTypeId} className="text-muted-foreground">
                  {u.name}
                  {u.reason === 'size_missing_weight' && (
                    <span className="opacity-70"> · חסר משקל לגודל</span>
                  )}{' '}
                  —{' '}
                  <Link href="/miniapp/settings/catalog" className="text-primary hover:underline">
                    {t('settings.set_recipe')}
                  </Link>
                </div>
              ))}
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}
