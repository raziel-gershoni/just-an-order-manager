'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useGoBack } from '@/hooks/useBackButton';
import { useApi } from '@/hooks/useApi';
import { useGroup } from '@/hooks/useGroup';
import { useT } from '@/hooks/useLang';
import { useToast } from '@/hooks/useToast';
import { Button } from '@/components/ui/Button';
import { StickySaveBar } from '@/components/ui/StickySaveBar';
import { Input, TextArea } from '@/components/ui/Input';
import { DatePicker } from '@/components/ui/DatePicker';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { cn, friendlyError } from '@/lib/utils';
import { Search, UserPlus, Minus, Plus, Trash2, Calendar, Zap, CalendarDays, Repeat, Check, Truck, CalendarClock, CopyPlus, AlertTriangle, MessageSquareText, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { getInitial, customerNameMatches } from '@/lib/name-utils';
import { classifyCity, resolveDeliveryFee, type DeliverySettings } from '@/lib/delivery';
import { computeOrderPricing } from '@/lib/pricing';
import { formatAllocation } from '@/lib/pricing-format';
import { Tag } from 'lucide-react';
import { pricingKey } from '@/lib/order-fingerprint';
import { addDaysStr, comingFriday, dayAfter, formatDateLong, formatDayMonth, todayStr, formatWeekdayShort, fridayOfWeek, rollWeeklyPast } from '@/lib/date-utils';
import { isFridayType, type NextChangeSection, type NextOccurrenceView } from '@/lib/order-next-change-types';
import { NextChangeConflictSheet, sectionsLabel } from '@/components/orders/NextChangeConflictSheet';
import type { SourceLine } from '@/lib/order-copy';
import { buildPrefill, money, nextHold, type PrefillEnv, type PrefillHold, type PrefillPatch } from '@/lib/order-prefill';
import type { OrderDraft } from '@/lib/order-draft-types';
import { parseChatNumber } from '@/lib/wa-chat-types';

interface Customer { id: number; name: string; city?: string | null; phones?: { id: number; phone: string; hasWhatsapp?: boolean }[] }
interface BreadSize { id: number; name: string; weightGrams: number | null; price: string; tiers?: Record<number, number> }
interface BreadAddition { id: number; name: string }
interface BreadType { id: number; name: string; enabledSizes?: BreadSize[]; enabledAdditions?: BreadAddition[] }
interface LineItem { breadTypeId: number; breadSizeId: number | null; breadAdditionIds: number[]; quantity: number; additionsCharged?: boolean | null }

type DeliveryType = 'shabbat' | 'asap' | 'specific_date' | 'weekly';

/**
 * An order read from a message, or the order it already became: GET
 * /order-drafts/<code> for one staff sent the bot, POST /order-drafts/from-chat
 * for a customer's own (which reads it, and answers its code too).
 */
type DraftResponse =
  | { status: 'ready'; groupId: number; code?: string; transcript: string; draft: OrderDraft; senderPhone?: string | null }
  | { status: 'used'; groupId: number; orderId: number | null };

/** Today's date in the device's local time, as yyyy-MM-dd. */
function localTodayIso(): string {
  return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/** A basket whose goods are already frozen, and what they come to. */
interface Baseline { key: string; goods: number }

/** A saved order as GET /orders/[id] returns it: what edit, next mode and a copy read. */
interface SavedOrder {
  id: number;
  customerId: number;
  customerName: string;
  deliveryType: string;
  deliveryDate: string | null;
  notes: string | null;
  status: string;
  isRecurring?: boolean;
  isDelivery?: boolean;
  deliveryFee?: string | number | null;
  totalOverride?: string | null;
  dealsEnabled?: boolean;
  additionsCharged?: boolean;
  calculatedTotal?: number;
  nextOccurrence?: NextOccurrenceView | null;
  items: SourceLine[];
}

interface GroupSettings {
  group?: {
    additionsSurcharge?: string;
    deliveryEnabled?: boolean;
    deliveryHomeCity?: string | null;
    deliveryFee?: string | number;
    deliveryFreeOver?: string | number | null;
    deliveryCities?: string[];
  };
}

/** What a plain edit was loaded with, to tell which parts of the order it changed. */
interface Loaded {
  notes: string;
  totalOverride: string;
  isDelivery: boolean;
  manualFee: string;
  deliveryType: DeliveryType;
  deliveryDate: string;
}

export default function NewOrderPage() {
  return (
    <Suspense fallback={
      <div className="p-5 space-y-4">
        <div className="h-10 rounded-xl bg-muted animate-pulse" />
        <div className="h-32 rounded-xl bg-muted animate-pulse" />
      </div>
    }>
      <OrderFormContent />
    </Suspense>
  );
}

const deliveryIcons: Record<DeliveryType, typeof Calendar> = {
  shabbat: Calendar,
  asap: Zap,
  specific_date: CalendarDays,
  weekly: Repeat,
};

function OrderFormContent() {
  const { apiFetch } = useApi();
  const { activeGroupId, activeGroupRole } = useGroup();
  const isAdmin = (activeGroupRole === 'owner' || activeGroupRole === 'manager');
  const router = useRouter();
  const searchParams = useSearchParams();
  const t = useT();
  const toast = useToast();

  const editId = searchParams.get('edit');
  // An edit is opened from its order, so saving goes back there (a new visit would leave the form behind it).
  const goBack = useGoBack(editId ? `/miniapp/orders/${editId}` : undefined);
  const presetCustomerId = searchParams.get('customerId');
  const isEdit = !!editId;
  // "From the next occurrence": the same form, saving what the next order of a
  // recurring chain changes, while this one stays as it is.
  const isNext = isEdit && searchParams.get('next') === '1';
  // "Order again": a new order that starts as a copy of a saved one.
  const copyFromId = isEdit ? null : searchParams.get('from');
  // An order read from a bot message. "Order again" wins when both are given.
  const draftParam = isEdit ? null : searchParams.get('draft');
  const draftCode = copyFromId ? null : draftParam;
  // A customer's WhatsApp message to make an order from ("צור הזמנה" under it on Telegram).
  const waMessageId = isEdit || copyFromId || draftCode ? null : searchParams.get('wa');

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [breadTypes, setBreadTypes] = useState<BreadType[]>([]);
  const [additionsSurcharge, setAdditionsSurcharge] = useState(0);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [customerId, setCustomerId] = useState<number | null>(
    presetCustomerId ? Number(presetCustomerId) : null
  );
  const [customerName, setCustomerName] = useState('');
  const [items, setItems] = useState<LineItem[]>([]);
  // The baskets whose prices are frozen — this order's, and in next mode also
  // the waiting change's — for telling a real item edit from a notes/date/fee
  // one. The server draws the same line before it re-prices, and the two have
  // to agree or the fee is judged on the wrong basket.
  const [baselines, setBaselines] = useState<Baseline[]>([]);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [orderDate, setOrderDate] = useState<string | null>(null);
  const [nextOcc, setNextOcc] = useState<NextOccurrenceView | null>(null);
  const [conflict, setConflict] = useState<NextChangeSection[] | null>(null);
  const [copiedFrom, setCopiedFrom] = useState<{ id: number; date: string | null; customerId: number; dropped: boolean; none: boolean; droppedTotal: boolean } | null>(null);
  // What a message said about the order (or a copy kept) of the delivery choice
  // holds until the customer is changed; see nextHold.
  const holdRef = useRef<PrefillHold | null>(null);
  const [draftBanner, setDraftBanner] = useState<{ transcript: string; warnings: string[]; filled: boolean } | null>(null);
  // The draft this form was filled from: saved with the order, so a message becomes one order only.
  const [draftId, setDraftId] = useState<string | null>(null);
  const [draftUsed, setDraftUsed] = useState<{ orderId: number | null } | null>(null);
  const [quickPicks, setQuickPicks] = useState<number[]>([]);
  const [deliveryType, setDeliveryType] = useState<DeliveryType>('shabbat');
  const [deliveryDate, setDeliveryDate] = useState('');
  // Set by tapping תאריך מסוים: from then on a date that happens to be next
  // Shabbat's Friday stays under תאריך מסוים instead of jumping to "הבאה".
  const [ownDate, setOwnDate] = useState(false);
  const [notes, setNotes] = useState('');
  const [totalOverride, setTotalOverride] = useState('');
  const [dealsEnabled, setDealsEnabled] = useState(true);
  const [additionsCharged, setAdditionsCharged] = useState(true);
  const [isRecurring, setIsRecurring] = useState(false);
  const [notifyCustomer, setNotifyCustomer] = useState(true);
  const [isDelivery, setIsDelivery] = useState(false);
  const [deliveryManualFee, setDeliveryManualFee] = useState('');
  const [delivSettings, setDelivSettings] = useState<DeliverySettings | null>(null);
  const [customerSearch, setCustomerSearch] = useState('');
  const [showNewCustomer, setShowNewCustomer] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState<string | null>(null);
  const [addSizeForIdx, setAddSizeForIdx] = useState<number | null>(null);
  const [newSizeName, setNewSizeName] = useState('');
  const [newSizeWeight, setNewSizeWeight] = useState('');
  const [newSizePrice, setNewSizePrice] = useState('');
  const [addingSize, setAddingSize] = useState(false);

  /** Fill the form from a prefill patch: only what it names, so the rest keeps its defaults. */
  function applyPrefill(p: PrefillPatch) {
    if (p.customerId !== undefined) setCustomerId(p.customerId);
    holdRef.current = p.hold;
    if (p.isDelivery !== undefined) setIsDelivery(p.isDelivery);
    if (p.deliveryManualFee !== undefined) setDeliveryManualFee(p.deliveryManualFee);
    if (p.dealsEnabled !== undefined) setDealsEnabled(p.dealsEnabled);
    if (p.additionsCharged !== undefined) setAdditionsCharged(p.additionsCharged);
    if (p.totalOverride !== undefined) setTotalOverride(p.totalOverride);
    if (p.notes !== undefined) setNotes(p.notes);
    if (p.deliveryType !== undefined) setDeliveryType(p.deliveryType);
    if (p.deliveryDate !== undefined) setDeliveryDate(p.deliveryDate);
    if (p.isRecurring !== undefined) setIsRecurring(p.isRecurring);
    if (p.customerSearch !== undefined) setCustomerSearch(p.customerSearch);
    if (p.newCustomerName !== undefined) setNewCustomerName(p.newCustomerName);
    if (p.newCustomerPhone !== undefined) setNewCustomerPhone(p.newCustomerPhone);
    if (p.showNewCustomer !== undefined) setShowNewCustomer(p.showNewCustomer);
    if (p.quickPicks !== undefined) setQuickPicks(p.quickPicks);
    setItems(p.items);
    if (p.banner.kind === 'copy') {
      const b = p.banner;
      setCopiedFrom({ id: b.id, date: b.date, customerId: b.customerId, dropped: b.dropped, none: b.none, droppedTotal: b.droppedTotal });
    } else {
      setDraftBanner({ transcript: p.banner.transcript, warnings: p.banner.warnings, filled: p.banner.filled });
    }
  }

  useEffect(() => {
    const loads: Promise<unknown>[] = [
      apiFetch<{ customers: Customer[] }>('/customers'),
      apiFetch<{ breadTypes: BreadType[] }>('/bread-types'),
    ];

    if (activeGroupId) {
      loads.push(apiFetch<GroupSettings>(`/groups/${activeGroupId}`));
    } else {
      loads.push(Promise.resolve({ group: { additionsSurcharge: '0' } }));
    }

    if (isEdit) {
      loads.push(apiFetch<{ order: SavedOrder }>(`/orders/${editId}`));
    } else if (copyFromId) {
      // Its own catch: an order that can't be read leaves a blank new order,
      // not a form that never loads.
      loads.push(
        apiFetch<{ order: SavedOrder }>(`/orders/${copyFromId}`).catch((e) => {
          console.error(`Order again: failed to load order ${copyFromId}`, e);
          toast.error(t('orders.copy_failed'));
          return null;
        })
      );
    }

    if (draftParam && copyFromId) {
      console.warn('[order-draft] both from and draft given, ignoring draft');
    } else if (draftCode) {
      loads.push(
        apiFetch<DraftResponse>(`/order-drafts/${draftCode}`).catch((e) => {
          console.error(`[order-draft] failed to load draft ${draftCode}`, e);
          toast.error(t('orders.draft_missing'));
          return null;
        })
      );
    } else if (waMessageId) {
      loads.push(
        apiFetch<DraftResponse>('/order-drafts/from-chat', {
          method: 'POST',
          body: JSON.stringify({ messageId: Number(waMessageId) }),
        }).catch((e) => {
          console.error(`[order-draft] failed to open customer message ${waMessageId}`, e);
          toast.error(t('orders.message_open_failed'));
          return null;
        })
      );
    }

    // Set when the screen is replaced by another: the form is never shown for a moment.
    let leaving = false;
    Promise.all(loads)
      .then((loaded) => {
        const [c, b, g, o] = loaded as [
          { customers: Customer[] },
          { breadTypes: BreadType[] },
          GroupSettings,
          { order: SavedOrder } | DraftResponse | null | undefined,
        ];
        setCustomers(c.customers);
        setBreadTypes(b.breadTypes);
        setAdditionsSurcharge(Number(g?.group?.additionsSurcharge ?? 0));
        setDelivSettings({
          enabled: Boolean(g?.group?.deliveryEnabled),
          homeCity: g?.group?.deliveryHomeCity ?? null,
          fee: Number(g?.group?.deliveryFee ?? 0),
          freeOver: g?.group?.deliveryFreeOver != null ? Number(g.group.deliveryFreeOver) : null,
          cities: g?.group?.deliveryCities ?? [],
        });
        if (isEdit && o && 'order' in o) {
          const order = o.order;
          if (order.status === 'delivered' || order.status === 'cancelled') {
            router.replace(`/miniapp/orders/${editId}`);
            return;
          }
          const occ: NextOccurrenceView | null = order.nextOccurrence ?? null;
          // Next mode needs an open recurring order to plan on; anything else
          // (stopped meanwhile, an old link) goes back to the order itself.
          if (isNext && !occ) {
            router.replace(`/miniapp/orders/${editId}`);
            return;
          }
          setNextOcc(occ);
          setOrderDate(order.deliveryDate ?? null);
          setCustomerId(order.customerId);
          setCustomerName(order.customerName);
          const orderItems: LineItem[] = order.items.map((i: { breadTypeId: number; breadSizeId: number | null; quantity: number; additions?: { id: number }[]; additionsCharged?: boolean | null }) => ({
            breadTypeId: i.breadTypeId,
            breadSizeId: i.breadSizeId ?? null,
            breadAdditionIds: (i.additions ?? []).map((a) => a.id),
            quantity: i.quantity,
            additionsCharged: i.additionsCharged ?? null,
          }));
          const orderDeals: boolean = order.dealsEnabled ?? true;
          const orderAdditions: boolean = order.additionsCharged ?? true;
          // The goods this order is actually charged for, frozen when it was
          // placed. The free-delivery threshold has to be judged against that,
          // not against what the same basket would cost at today's prices.
          const frozen: Baseline[] =
            typeof order.calculatedTotal === 'number'
              ? [{ key: pricingKey(orderItems, orderDeals, orderAdditions), goods: order.calculatedTotal }]
              : [];

          // In next mode each part starts from the waiting change when it holds
          // that part, else from this order — what the next one would be.
          const plan = isNext ? occ?.change ?? null : null;
          const basket = plan?.basket;
          if (basket) {
            const planItems: LineItem[] = basket.items.map((i) => ({
              breadTypeId: i.breadTypeId,
              breadSizeId: i.breadSizeId,
              breadAdditionIds: i.breadAdditionIds,
              quantity: i.quantity,
              additionsCharged: i.additionsCharged,
            }));
            setItems(planItems);
            setDealsEnabled(basket.dealsEnabled);
            setAdditionsCharged(basket.additionsCharged);
            setTotalOverride(basket.totalOverride ? String(Number(basket.totalOverride)) : '');
            setIsDelivery(basket.isDelivery);
            setDeliveryManualFee(money(basket.deliveryFee));
            frozen.push({ key: pricingKey(planItems, basket.dealsEnabled, basket.additionsCharged), goods: basket.goods });
          } else {
            setItems(orderItems);
            setDealsEnabled(orderDeals);
            setAdditionsCharged(orderAdditions);
            setTotalOverride(order.totalOverride ? String(Number(order.totalOverride)) : '');
            setIsDelivery(Boolean(order.isDelivery));
            setDeliveryManualFee(money(order.deliveryFee));
          }
          setBaselines(frozen);
          setNotes(plan && plan.notes !== undefined ? plan.notes ?? '' : order.notes || '');
          if (isNext && occ) {
            setDeliveryType((plan?.schedule?.deliveryType ?? order.deliveryType) as DeliveryType);
            // The date box starts on the day the next order would land, so
            // switching to "a specific date" offers next week, not this one.
            setDeliveryDate((plan?.schedule ? occ.date : occ.plainDate) ?? '');
          } else {
            setDeliveryType(order.deliveryType as DeliveryType);
            setDeliveryDate(order.deliveryDate || '');
          }
          setIsRecurring(order.deliveryType !== 'asap' && Boolean(order.isRecurring));
          setLoaded({
            notes: order.notes || '',
            totalOverride: order.totalOverride ? String(Number(order.totalOverride)) : '',
            isDelivery: Boolean(order.isDelivery),
            manualFee: money(order.deliveryFee),
            deliveryType: order.deliveryType as DeliveryType,
            deliveryDate: order.deliveryDate || '',
          });
        } else if (!isEdit) {
          // The same customer, basket, pickup or delivery, notes and price
          // terms as the saved order, as the weekly repeat copies them; not its
          // day (a specific date is picked again), and not the repeat itself.
          const src = copyFromId && o && 'order' in o ? o.order : undefined;
          const env: PrefillEnv = {
            customers: c.customers,
            breadTypes: b.breadTypes,
            deliveryEnabled: Boolean(g?.group?.deliveryEnabled),
            today: localTodayIso(),
          };
          const draftRes = (draftCode || waMessageId) && o && 'status' in o ? o : null;
          let filled = false;
          if (src) {
            applyPrefill(buildPrefill({ kind: 'copy', order: src }, env));
            filled = true;
          } else if (draftRes && draftRes.groupId !== activeGroupId) {
            // Never open another bakery's order in this one.
            console.error(`[order-draft] draft ${draftCode} belongs to another bakery`);
            toast.error(t('orders.draft_other_bakery'));
          } else if (draftRes?.status === 'used' && waMessageId && draftRes.orderId != null) {
            // Someone already made the order from this message: show it.
            leaving = true;
            toast.success(t('orders.draft_used').replace('{id}', String(draftRes.orderId)));
            router.replace(`/miniapp/orders/${draftRes.orderId}`);
            return;
          } else if (draftRes?.status === 'used') {
            setDraftUsed({ orderId: draftRes.orderId });
          } else if (draftRes?.status === 'ready') {
            const code = draftRes.code ?? draftCode!;
            try {
              applyPrefill(
                buildPrefill(
                  { kind: 'draft', code, transcript: draftRes.transcript, draft: draftRes.draft, senderPhone: draftRes.senderPhone },
                  env
                )
              );
              setDraftId(code);
              filled = true;
            } catch (e) {
              console.error(`[order-draft] prefill failed ${code}`, e);
              toast.error(t('orders.draft_missing'));
            }
          }
          if (!filled && b.breadTypes.length > 0) {
            const firstType = b.breadTypes[0];
            const defaultSize = firstType.enabledSizes?.[0];
            setItems([{ breadTypeId: firstType.id, breadSizeId: defaultSize?.id ?? null, breadAdditionIds: [], quantity: 1 }]);
          }
        }
      })
      .catch((e) => {
        console.error('New order: failed to load the form', e);
        toast.error(t('orders.load_failed'));
      })
      .finally(() => {
        if (!leaving) setLoading(false);
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-suggest delivery when the selected customer's city changes (create mode).
  useEffect(() => {
    if (isEdit || !delivSettings) return;
    const held = nextHold(holdRef.current, customerId);
    holdRef.current = held.hold;
    if (held.clearFee) setDeliveryManualFee('');
    if (held.skipSuggest) return;
    const cust = customers.find((c) => c.id === customerId);
    setIsDelivery(classifyCity(cust?.city ?? null, delivSettings).available);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId, delivSettings, customers]);

  const filteredCustomers = customers.filter((c) =>
    !customerSearch.trim() || customerNameMatches(c.name, customerSearch)
  );

  function updateItem(index: number, update: Partial<LineItem>) {
    setItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, ...update } : item))
    );
  }

  function removeItem(index: number) {
    setItems((prev) => prev.filter((_, i) => i !== index));
  }

  function addItem() {
    if (breadTypes.length === 0) return;
    const firstType = breadTypes[0];
    const defaultSize = firstType.enabledSizes?.[0];
    setItems((prev) => [...prev, { breadTypeId: firstType.id, breadSizeId: defaultSize?.id ?? null, breadAdditionIds: [], quantity: 1 }]);
  }

  const [creatingCustomer, setCreatingCustomer] = useState(false);

  async function handleCreateCustomer() {
    // Guarded and caught. A failed POST rejected into nothing at all — no
    // toast, no line in front of the owner — and a second tap during a slow
    // one created the customer twice, splitting that person's history and
    // temperature score between two rows nothing merges.
    if (!newCustomerName.trim() || creatingCustomer) return;
    setCreatingCustomer(true);
    try {
      if (newCustomerPhone) {
        // Everyone who got the customer's message can be on this form at once:
        // whoever is second takes the customer the first one just added.
        const wanted = parseChatNumber(newCustomerPhone);
        const { customers: now } = await apiFetch<{ customers: Customer[] }>('/customers');
        const saved = wanted ? now.find((c) => (c.phones ?? []).some((p) => parseChatNumber(p.phone) === wanted)) : undefined;
        if (saved) {
          setCustomers(now);
          setCustomerId(saved.id);
          setShowNewCustomer(false);
          setNewCustomerName('');
          setNewCustomerPhone(null);
          return;
        }
      }
      const { customer } = await apiFetch<{ customer: Customer }>('/customers', {
        method: 'POST',
        body: JSON.stringify({ name: newCustomerName.trim(), ...(newCustomerPhone ? { phone: newCustomerPhone } : {}) }),
      });
      setCustomers((prev) => [...prev, customer]);
      setCustomerId(customer.id);
      setShowNewCustomer(false);
      setNewCustomerName('');
      // Theirs now: another new customer added here is someone else.
      setNewCustomerPhone(null);
    } catch (e) {
      toast.error(friendlyError(e, t('customers.save_failed')));
    } finally {
      setCreatingCustomer(false);
    }
  }

  function openAddSize(idx: number) {
    setAddSizeForIdx(idx);
    setNewSizeName('');
    setNewSizeWeight('');
    setNewSizePrice('');
  }

  function cancelAddSize() {
    setAddSizeForIdx(null);
    setNewSizeName('');
    setNewSizeWeight('');
    setNewSizePrice('');
  }

  // Create a size on the fly and enable it for the bread type being ordered, then
  // select it for this line item. Two calls: create the global size, then additively
  // link it to the type (keeps the type's other sizes and price overrides intact).
  async function handleCreateSize(idx: number) {
    const item = items[idx];
    if (!item || !newSizeName.trim() || !newSizePrice || !activeGroupId) return;
    setAddingSize(true);
    try {
      const { size } = await apiFetch<{ size: BreadSize }>(
        `/groups/${activeGroupId}/bread-sizes`,
        {
          method: 'POST',
          body: JSON.stringify({
            name: newSizeName.trim(),
            weightGrams: newSizeWeight ? Number(newSizeWeight) : null,
            price: newSizePrice,
          }),
        }
      );
      await apiFetch(`/groups/${activeGroupId}/bread-types/${item.breadTypeId}/sizes`, {
        method: 'POST',
        body: JSON.stringify({ breadSizeId: size.id }),
      });
      setBreadTypes((prev) =>
        prev.map((bt) =>
          bt.id === item.breadTypeId
            ? {
                ...bt,
                enabledSizes: [
                  ...(bt.enabledSizes ?? []),
                  { id: size.id, name: size.name, weightGrams: size.weightGrams, price: size.price },
                ],
              }
            : bt
        )
      );
      updateItem(idx, { breadSizeId: size.id });
      cancelAddSize();
      toast.success(t('form.size_added'));
    } catch (e) {
      toast.error(friendlyError(e, t('form.size_add_failed')));
    } finally {
      setAddingSize(false);
    }
  }

  /**
   * The parts of a waiting next-occurrence change this plain edit also touches.
   * Only those need asking about: an edit to anything else carries forward on
   * its own, as edits always have.
   */
  /** Whether this plain edit moves this week's order to another day. */
  function movesThisWeek(): boolean {
    if (!loaded) return false;
    return (
      deliveryType !== loaded.deliveryType ||
      (deliveryType === 'specific_date' && deliveryDate !== loaded.deliveryDate)
    );
  }

  function conflictingSections(): NextChangeSection[] {
    const waiting = nextOcc?.change?.sections ?? [];
    const stillRepeats = deliveryType !== 'asap' && isRecurring;
    if (waiting.length === 0 || !loaded || !stillRepeats) return [];
    const changed: NextChangeSection[] = [];
    if (
      repriced ||
      totalOverride !== loaded.totalOverride ||
      isDelivery !== loaded.isDelivery ||
      deliveryManualFee !== loaded.manualFee
    ) {
      changed.push('basket');
    }
    if (notes !== loaded.notes) changed.push('notes');
    if (movesThisWeek()) changed.push('schedule');
    return changed.filter((s) => waiting.includes(s));
  }

  function handleSubmit() {
    if (!customerId || items.length === 0) return;
    if (isNext) {
      void saveNextChange();
      return;
    }
    if (isEdit) {
      const conflicts = conflictingSections();
      if (conflicts.length > 0) {
        setConflict(conflicts);
        return;
      }
    }
    void saveOrder();
  }

  async function saveNextChange() {
    setSubmitting(true);
    try {
      const { nextOccurrence } = await apiFetch<{ nextOccurrence: NextOccurrenceView | null }>(
        `/orders/${editId}/next-change`,
        {
          method: 'PUT',
          body: JSON.stringify({
            deliveryType,
            deliveryDate: deliveryType === 'specific_date' ? deliveryDate : undefined,
            items,
            notes,
            totalOverride: totalOverride || null,
            isDelivery,
            deliveryFee: effectiveFee.toFixed(2),
            dealsEnabled,
            additionsCharged,
          }),
        }
      );
      if (nextOccurrence?.change && nextOccurrence.date) {
        toast.success(t('orders.next_change_saved').replace('{date}', formatWeekdayShort(nextOccurrence.date)));
      } else {
        toast.success(t('orders.next_change_none'));
      }
      goBack();
    } catch (e) {
      if ((e as { status?: number }).status === 409) {
        toast.error(t('orders.next_change_too_late'));
        goBack();
      } else {
        toast.error(friendlyError(e, t('orders.update_failed')));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function saveOrder(dropNextChange?: NextChangeSection[]) {
    setConflict(null);
    setSubmitting(true);
    try {
      if (isEdit) {
        await apiFetch(`/orders/${editId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            deliveryType,
            deliveryDate: deliveryType === 'specific_date' ? deliveryDate : undefined,
            items,
            // Sent even when empty. `|| undefined` drops the key from the JSON
            // and the route's "did they send notes?" guard never runs, so
            // deleting a note saved nothing, said "ההזמנה עודכנה", and left the
            // old text on the print sheet and in every recurring clone.
            notes,
            totalOverride: totalOverride || null,
            isDelivery,
            deliveryFee: effectiveFee.toFixed(2),
            isRecurring: deliveryType === 'asap' ? false : isRecurring,
            dealsEnabled,
            additionsCharged,
            ...(dropNextChange?.length ? { dropNextChange } : {}),
          }),
        });
        toast.success(t('orders.updated'));
        goBack();
      } else {
        await apiFetch('/orders', {
          method: 'POST',
          body: JSON.stringify({
            customerId,
            deliveryType,
            deliveryDate: deliveryType === 'specific_date' ? deliveryDate : undefined,
            items,
            notes: notes || undefined,
            totalOverride: totalOverride || null,
            isDelivery,
            deliveryFee: effectiveFee.toFixed(2),
            isRecurring: deliveryType === 'asap' ? false : isRecurring,
            dealsEnabled,
            additionsCharged,
            notifyCustomer,
            ...(draftId ? { draftId } : {}),
          }),
        });
        toast.success(t('orders.created'));
        router.push('/miniapp');
      }
    } catch (e) {
      const status = (e as { status?: number } | null)?.status;
      console.error(
        draftId ? '[order-draft] save failed' : 'New order: save failed',
        draftId ? { draftId, status, error: String(e) } : e
      );
      toast.error(
        status === 409 && draftId
          ? t('orders.draft_already_saved')
          : isEdit ? t('orders.update_failed') : t('orders.create_failed')
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <>
        <PageHeader title={isEdit ? (isNext ? t('orders.next_change_title').replace('{date}', '…') : t('orders.edit')) : t('orders.new_order')} />
        <div className="p-5 space-y-4">
          {waMessageId && (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              {t('orders.reading_message')}
            </p>
          )}
          <div className="h-24 rounded-xl bg-muted animate-pulse" />
          <div className="h-32 rounded-xl bg-muted animate-pulse" />
          <div className="h-20 rounded-xl bg-muted animate-pulse" />
        </div>
      </>
    );
  }

  const selectedCustomer = isEdit
    ? { id: customerId!, name: customerName }
    : customers.find((c) => c.id === customerId);

  // Live order total via the shared pricing engine, so the owner sees the exact
  // bulk-deal price the server will charge (breakdown included).
  const pricedLines = items
    .map((item) => {
      const type = breadTypes.find((bt) => bt.id === item.breadTypeId);
      const size = type?.enabledSizes?.find((s) => s.id === item.breadSizeId);
      return size ? { item, size } : null;
    })
    .filter((x): x is { item: LineItem; size: BreadSize } => x !== null);
  const hasPricedItem = pricedLines.length > 0;
  const tierQtysBySize: Record<number, number[]> = {};
  for (const { size } of pricedLines) {
    const qtys = Object.keys(size.tiers ?? {}).map(Number);
    if (qtys.length) tierQtysBySize[size.id] = qtys;
  }
  const livePricing = computeOrderPricing({
    lines: pricedLines.map(({ item, size }) => ({
      breadTypeId: item.breadTypeId,
      breadSizeId: item.breadSizeId,
      quantity: item.quantity,
      unitPrice: Number(size.price),
      hasAdditions: item.breadAdditionIds.length > 0,
      chargeAdditions: item.additionsCharged ?? additionsCharged, // per-line override else order default
      tierPrices: size.tiers ?? {},
    })),
    tierQtysBySize,
    surcharge: additionsSurcharge,
    dealsEnabled,
    deliveryFee: 0,
    totalOverride: null,
  });
  const liveTotal = livePricing.goods;
  const hasDeal = livePricing.rows.some((r) => r.kind === 'pack');

  // Delivery: classify the customer's city + resolve the fee live.
  const custCity = customers.find((c) => c.id === customerId)?.city ?? null;
  const deliveryAvailable = delivSettings
    ? classifyCity(custCity, delivSettings).available
    : false;
  // A non-item edit keeps the frozen snapshot server-side, so the fee must be
  // judged on the same figure: a catalog price rise crossing the free-delivery
  // threshold in the meantime would otherwise zero a fee this order's own goods
  // never earned. Touch the items and the order re-prices, so live is right.
  // The flags count too: the route re-prices when dealsEnabled or
  // additionsCharged move, even if no line was touched, so pricing the fee on
  // the pre-toggle figure would bill a fee the re-priced order does not carry.
  const currentKey = pricingKey(items, dealsEnabled, additionsCharged);
  const frozenBaseline = baselines.find((b) => b.key === currentKey);
  const repriced = frozenBaseline == null;
  const goodsForThisOrder = frozenBaseline ? frozenBaseline.goods : liveTotal;
  const computedFee = delivSettings
    ? resolveDeliveryFee({
        city: custCity,
        subtotal: goodsForThisOrder,
        settings: delivSettings,
        manualFee: Number(deliveryManualFee || 0),
      })
    : Number(deliveryManualFee || 0);
  const effectiveFee = isDelivery ? computedFee : 0;

  // Earliest selectable delivery date (today, local time) as yyyy-MM-dd
  const todayIso = localTodayIso();

  // שבת is the coming Friday — today, on a Friday. "הבאה" beside it is the
  // Friday after: saved as a plain specific date, shown as "הבאה" again when
  // the order is opened while that is still next Shabbat. Not in next mode,
  // where שבת already means that week's Friday.
  // The bakery's day, as the server resolves שבת — not the phone's.
  const nextShabbat = addDaysStr(comingFriday(todayStr()), 7);
  const onNextShabbat =
    !isNext && !ownDate && deliveryType === 'specific_date' && deliveryDate === nextShabbat;

  // A next occurrence always has a day: no "בהקדם" there.
  const deliveryOptions = ([
    ['shabbat', t('delivery.shabbat')],
    ['asap', t('delivery.asap')],
    ['specific_date', t('delivery.specific_date')],
    ['weekly', t('delivery.weekly')],
  ] as [DeliveryType, string][]).filter(([type]) => !isNext || type !== 'asap');

  // Next mode: the day the change starts, by the server's rules. The next
  // occurrence keeps its week — שבת/שבועי land on that week's Friday, a
  // specific date is the one picked, and a Friday already planned stays put.
  const plannedFriday =
    nextOcc?.change?.schedule && isFridayType(nextOcc.change.schedule.deliveryType) ? nextOcc.date : null;
  const nextDate =
    isNext && nextOcc
      ? deliveryType === 'specific_date'
        ? deliveryDate || null
        : plannedFriday ??
          (nextOcc.plainDate ? rollWeeklyPast(fridayOfWeek(nextOcc.plainDate), nextOcc.floor) : null)
      : null;
  const minDate = isNext && nextOcc ? dayAfter(nextOcc.floor) : todayIso;
  const waiting = !isNext ? nextOcc?.change ?? null : null;

  return (
    <>
      <PageHeader
        title={
          isNext
            ? t('orders.next_change_title').replace('{date}', nextDate ? formatDayMonth(nextDate) : '…')
            : isEdit
              ? t('orders.edit')
              : t('orders.new_order')
        }
      />
      <div className="p-5 space-y-4 animate-fade-in">
        {/* Next mode says up front which order this is not touching. */}
        {isNext && orderDate && (
          <Card className="border-primary/30 bg-primary/5">
            <div className="flex items-start gap-2.5">
              <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <p className="text-sm">
                {t('orders.next_change_keeps')
                  .replace('{date}', formatWeekdayShort(orderDate))
                  .replace('{next}', nextDate ? formatWeekdayShort(nextDate) : '…')}
              </p>
            </div>
          </Card>
        )}
        {/* A plain edit while a change waits: say so, since this edit then
            reaches this week only for the parts the change holds. */}
        {waiting && nextOcc?.date && (
          <Card className="border-primary/30 bg-primary/5">
            <div className="flex items-start gap-2.5">
              <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <p className="text-sm">
                {t('orders.next_change_pending')
                  .replace('{date}', formatWeekdayShort(nextOcc.date))
                  .replace('{sections}', sectionsLabel(t, waiting.sections))}
              </p>
            </div>
          </Card>
        )}

        {copiedFrom && (
          <Card className="border-primary/30 bg-primary/5">
            <div className="flex items-start gap-2.5">
              <CopyPlus className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <div className="space-y-1 text-sm">
                <p>
                  {(copiedFrom.date ? t('orders.copied_from') : t('orders.copied_from_nodate'))
                    .replace('{id}', String(copiedFrom.id))
                    .replace('{date}', copiedFrom.date ? formatWeekdayShort(copiedFrom.date) : '')}
                </p>
                {copiedFrom.dropped && (
                  <p className="flex items-start gap-1.5 text-warning">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {t(
                      copiedFrom.none
                        ? 'orders.copied_none'
                        : copiedFrom.droppedTotal
                          ? 'orders.copied_dropped_total'
                          : 'orders.copied_dropped'
                    )}
                  </p>
                )}
              </div>
            </div>
          </Card>
        )}

        {draftBanner && (
          <Card className="border-primary/30 bg-primary/5">
            <div className="flex items-start gap-2.5">
              <MessageSquareText className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <div className="min-w-0 flex-1 space-y-1 text-sm">
                {draftBanner.filled && <p>{t('orders.draft_filled')}</p>}
                {draftBanner.transcript && (
                  <details>
                    <summary className="cursor-pointer text-muted-foreground">{t(waMessageId ? 'orders.customer_message' : 'orders.draft_heard')}</summary>
                    <p className="mt-1 whitespace-pre-wrap break-words" dir="auto">{draftBanner.transcript}</p>
                  </details>
                )}
                {draftBanner.warnings.map((w, i) => (
                  <p key={i} className="flex items-start gap-1.5 text-warning">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {w}
                  </p>
                ))}
              </div>
            </div>
          </Card>
        )}

        {draftUsed && (
          <Card className="border-primary/30 bg-primary/5">
            <div className="flex items-start gap-2.5">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />
              <div className="space-y-1 text-sm">
                <p>
                  {draftUsed.orderId != null
                    ? t('orders.draft_used').replace('{id}', String(draftUsed.orderId))
                    : t('orders.draft_used').replace(/\s*\(#\{id\}\)/, '')}
                </p>
                {draftUsed.orderId != null && (
                  <Link href={`/miniapp/orders/${draftUsed.orderId}`} className="font-medium text-primary underline">
                    {t('orders.draft_used_open')}
                  </Link>
                )}
              </div>
            </div>
          </Card>
        )}

        {/* Customer */}
        <Card>
          <h3 className="font-semibold mb-3">{t('form.customer')}</h3>
          {isEdit ? (
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center text-sm font-bold text-primary">
                {getInitial(customerName)}
              </div>
              <span className="font-medium">{customerName}</span>
            </div>
          ) : customerId ? (
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center text-sm font-bold text-primary">
                  {getInitial(selectedCustomer?.name ?? '')}
                </div>
                <span className="font-medium">{selectedCustomer?.name}</span>
                <Check className="h-4 w-4 text-success" />
              </div>
              <Button variant="ghost" size="sm" onClick={() => setCustomerId(null)}>
                {t('form.change')}
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              {quickPicks.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs text-muted-foreground">{t('orders.draft_did_you_mean')}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {quickPicks.flatMap((id) => {
                      const c = customers.find((x) => x.id === id);
                      return c ? [c] : [];
                    }).map((c) => (
                      <button
                        key={c.id}
                        className="px-2.5 py-1.5 rounded-md text-xs font-medium border bg-primary/10 border-primary/30 text-primary"
                        onClick={() => { setCustomerId(c.id); setCustomerSearch(''); }}
                      >
                        {c.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="relative">
                <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <input
                  className="w-full rounded-lg border border-input bg-card ps-9 pe-3 py-2.5 text-base outline-none focus:border-ring focus:ring-2 focus:ring-ring/20 placeholder:text-muted-foreground/50"
                  placeholder={t('form.search_customer')}
                  value={customerSearch}
                  onChange={(e) => setCustomerSearch(e.target.value)}
                />
              </div>
              <div className="max-h-40 overflow-y-auto space-y-0.5">
                {filteredCustomers.map((c) => (
                  <button
                    key={c.id}
                    className="w-full text-start px-3 py-2.5 rounded-lg hover:bg-muted transition-colors flex items-center gap-2"
                    onClick={() => { setCustomerId(c.id); setCustomerSearch(''); }}
                  >
                    <div className="w-7 h-7 rounded-full bg-muted flex items-center justify-center text-xs font-bold text-muted-foreground">
                      {getInitial(c.name)}
                    </div>
                    {c.name}
                  </button>
                ))}
              </div>
              {!showNewCustomer ? (
                <Button variant="ghost" size="sm" onClick={() => setShowNewCustomer(true)}>
                  <UserPlus className="h-4 w-4" />
                  {t('form.add_customer')}
                </Button>
              ) : (
                <div className="space-y-1.5 animate-expand">
                  <div className="flex gap-2">
                    <Input
                      placeholder={t('form.customer_name')}
                      value={newCustomerName}
                      onChange={(e) => setNewCustomerName(e.target.value)}
                      className="flex-1"
                    />
                    <Button
                      size="sm"
                      loading={creatingCustomer}
                      disabled={!newCustomerName.trim()}
                      onClick={handleCreateCustomer}
                    >
                      {t('form.add')}
                    </Button>
                  </div>
                  {newCustomerPhone && (
                    <p className="text-xs text-muted-foreground">
                      {t('orders.new_customer_phone').split('{phone}')[0]}
                      <span dir="ltr">{newCustomerPhone}</span>
                      {t('orders.new_customer_phone').split('{phone}')[1]}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </Card>

        {/* Line Items */}
        <Card>
          <h3 className="font-semibold mb-3">{t('form.bread_type')}</h3>
          <div className="space-y-3">
            {items.map((item, idx) => {
              const selectedType = breadTypes.find((bt) => bt.id === item.breadTypeId);
              const sizes = selectedType?.enabledSizes ?? [];
              return (
                <div
                  key={idx}
                  className="rounded-xl border border-border/60 bg-muted/30 p-3 space-y-2.5"
                >
                  {/* Bread type — primary, full width */}
                  <select
                    className="w-full rounded-lg border border-input bg-card px-3 py-3 text-base font-medium outline-none transition-colors focus:border-ring focus:ring-2 focus:ring-ring/20"
                    value={item.breadTypeId}
                    onChange={(e) => {
                      const newTypeId = Number(e.target.value);
                      const newType = breadTypes.find((bt) => bt.id === newTypeId);
                      const defaultSize = newType?.enabledSizes?.[0];
                      updateItem(idx, { breadTypeId: newTypeId, breadSizeId: defaultSize?.id ?? null, breadAdditionIds: [] });
                    }}
                  >
                    {breadTypes.map((bt) => (
                      <option key={bt.id} value={bt.id}>
                        {bt.name}
                      </option>
                    ))}
                  </select>

                  {/* Size chips — secondary */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {sizes.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        className={cn(
                          'px-2.5 py-1.5 rounded-md text-xs font-medium transition-all border',
                          item.breadSizeId === s.id
                            ? 'bg-primary/10 border-primary/30 text-primary shadow-sm'
                            : 'bg-card border-border hover:bg-muted text-muted-foreground'
                        )}
                        onClick={() => updateItem(idx, { breadSizeId: s.id })}
                      >
                        {s.name}
                        {s.weightGrams != null && (
                          <span className="tabular-nums opacity-70"> {s.weightGrams}g</span>
                        )}
                        <span className="tabular-nums opacity-70"> ₪{s.price}</span>
                      </button>
                    ))}
                    {isAdmin && addSizeForIdx !== idx && (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded-md border border-dashed border-primary/40 px-2.5 py-1.5 text-xs font-medium text-primary transition-all hover:bg-primary/5 active:scale-95"
                        onClick={() => openAddSize(idx)}
                      >
                        <Plus className="h-3 w-3" />
                        {t('form.add_size')}
                      </button>
                    )}
                    {sizes.length === 0 && !isAdmin && (
                      <span className="px-1 py-1.5 text-xs text-destructive/80">
                        {t('form.no_sizes_for_type')}
                      </span>
                    )}
                  </div>

                  {/* Inline create-size form (admin only) */}
                  {isAdmin && addSizeForIdx === idx && (
                    <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-dashed border-primary/30 bg-primary/5 p-2 animate-expand">
                      <Input
                        autoFocus
                        placeholder={t('form.size_name')}
                        value={newSizeName}
                        onChange={(e) => setNewSizeName(e.target.value)}
                        className="flex-1 min-w-[5rem]"
                      />
                      <Input
                        type="number"
                        inputMode="numeric"
                        placeholder={t('form.size_weight')}
                        value={newSizeWeight}
                        onChange={(e) => setNewSizeWeight(e.target.value)}
                        className="w-[4.5rem]"
                      />
                      <Input
                        type="number"
                        inputMode="decimal"
                        placeholder={t('form.size_price')}
                        value={newSizePrice}
                        onChange={(e) => setNewSizePrice(e.target.value)}
                        className="w-[4.5rem]"
                      />
                      <Button
                        size="sm"
                        onClick={() => handleCreateSize(idx)}
                        loading={addingSize}
                        disabled={!newSizeName.trim() || !newSizePrice}
                      >
                        {t('form.add')}
                      </Button>
                      <button
                        type="button"
                        className="px-2 py-1.5 text-xs text-muted-foreground hover:text-foreground"
                        onClick={cancelAddSize}
                      >
                        {t('form.cancel')}
                      </button>
                    </div>
                  )}

                  {/* Additions — multi-select chips */}
                  {(selectedType?.enabledAdditions?.length ?? 0) > 0 && (
                    <div>
                      <div className="text-xs text-muted-foreground mb-1.5 px-1 flex items-center gap-1.5">
                        <span>{t('form.additions')}</span>
                        {additionsSurcharge > 0 && item.breadAdditionIds.length > 0 && (
                          <button
                            type="button"
                            onClick={() => updateItem(idx, { additionsCharged: !(item.additionsCharged ?? additionsCharged) })}
                            title={t('order.charge_additions')}
                            className={cn(
                              '-my-0.5 rounded border px-1.5 py-0.5 tabular-nums transition-colors',
                              (item.additionsCharged ?? additionsCharged)
                                ? 'border-primary/30 bg-primary/10 text-primary'
                                : 'border-border text-muted-foreground/60 line-through'
                            )}
                          >
                            +₪{additionsSurcharge}
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {selectedType!.enabledAdditions!.map((a) => {
                          const selected = item.breadAdditionIds.includes(a.id);
                          return (
                            <button
                              key={a.id}
                              type="button"
                              className={cn(
                                'px-2.5 py-1.5 rounded-md text-xs font-medium transition-all border',
                                selected
                                  ? 'bg-primary/10 border-primary/30 text-primary shadow-sm'
                                  : 'bg-card border-border hover:bg-muted text-muted-foreground'
                              )}
                              onClick={() => {
                                const next = selected
                                  ? item.breadAdditionIds.filter((id) => id !== a.id)
                                  : [...item.breadAdditionIds, a.id];
                                updateItem(idx, { breadAdditionIds: next });
                              }}
                            >
                              {a.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Stepper + delete — tertiary controls row */}
                  <div className="flex items-center gap-2 pt-0.5">
                    <div className="inline-flex items-center rounded-lg border border-border bg-card p-0.5 shadow-sm">
                      <button
                        type="button"
                        aria-label="decrease"
                        className="w-10 h-10 rounded-md flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground active:scale-95 transition-all"
                        onClick={() => updateItem(idx, { quantity: Math.max(1, item.quantity - 1) })}
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <span className="w-10 text-center font-bold tabular-nums text-base">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        aria-label="increase"
                        className="w-10 h-10 rounded-md flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground active:scale-95 transition-all"
                        onClick={() => updateItem(idx, { quantity: item.quantity + 1 })}
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="flex-1" />
                    {items.length > 1 && (
                      <button
                        type="button"
                        aria-label="remove item"
                        className="w-10 h-10 rounded-lg text-destructive/70 hover:text-destructive hover:bg-destructive/10 flex items-center justify-center transition-all active:scale-95"
                        onClick={() => removeItem(idx)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <Button variant="ghost" size="sm" className="mt-3" onClick={addItem}>
            <Plus className="h-4 w-4" />
            {t('form.add')}
          </Button>
        </Card>

        {/* Delivery */}
        <Card>
          <h3 className="font-semibold mb-3">{t('form.delivery')}</h3>
          <div className="grid grid-cols-2 gap-2">
            {deliveryOptions.map(([type, label]) => {
              const Icon = deliveryIcons[type];
              const on = deliveryType === type && !(type === 'specific_date' && onNextShabbat);
              const pick = () => {
                setDeliveryType(type);
                if (type === 'specific_date') setOwnDate(true);
                // "Repeat weekly" is hidden for asap; clear it so a stale flag
                // can't ride along on a now-asap order.
                if (type === 'asap') setIsRecurring(false);
              };
              const tile = 'flex items-center gap-2 py-3 text-sm font-medium transition-all';
              const tileOn = 'bg-primary/10 text-primary';
              const tileOff = 'bg-card text-foreground hover:bg-muted';
              if (type === 'shabbat' && !isNext) {
                // One tile in two halves: this Shabbat, and the one after.
                return (
                  <div
                    key={type}
                    className={cn(
                      'flex overflow-hidden rounded-lg border',
                      on || onNextShabbat ? 'border-primary/30' : 'border-border'
                    )}
                  >
                    <button
                      type="button"
                      aria-pressed={on}
                      className={cn(tile, 'min-w-0 flex-1 whitespace-nowrap px-3', on ? tileOn : tileOff)}
                      onClick={pick}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      {label}
                    </button>
                    <span className={cn('w-px', on || onNextShabbat ? 'bg-primary/30' : 'bg-border')} aria-hidden />
                    <button
                      type="button"
                      aria-pressed={onNextShabbat}
                      aria-label={t('delivery.next_shabbat_aria').replace('{date}', formatDateLong(nextShabbat))}
                      className={cn(tile, 'shrink-0 whitespace-nowrap px-3', onNextShabbat ? tileOn : tileOff)}
                      onClick={() => {
                        setDeliveryType('specific_date');
                        setDeliveryDate(nextShabbat);
                        setOwnDate(false);
                      }}
                    >
                      {t('delivery.next_shabbat')}
                    </button>
                  </div>
                );
              }
              return (
                <button
                  key={type}
                  type="button"
                  aria-pressed={on}
                  className={cn(tile, 'rounded-lg border px-4', on ? cn(tileOn, 'border-primary/30') : cn(tileOff, 'border-border'))}
                  onClick={pick}
                >
                  <Icon className="h-4 w-4" />
                  {label}
                </button>
              );
            })}
          </div>
          {deliveryType === 'specific_date' && !onNextShabbat && (
            <DatePicker value={deliveryDate} min={minDate} onChange={setDeliveryDate} className="mt-3" />
          )}
          {isNext && nextDate && (
            <p className="mt-3 flex items-center gap-1.5 text-sm text-muted-foreground">
              <CalendarClock className="h-3.5 w-3.5" />
              {t('orders.next_change_starts').replace('{date}', formatWeekdayShort(nextDate))}
            </p>
          )}
          {!isNext && deliveryType !== 'asap' && (
            <label className="mt-3 flex items-start gap-2.5 cursor-pointer p-2.5 -mx-2.5 rounded-lg hover:bg-muted/50 transition-colors">
              <input
                type="checkbox"
                checked={isRecurring}
                onChange={(e) => setIsRecurring(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-primary cursor-pointer"
              />
              <div className="flex-1">
                <div className="flex items-center gap-1.5 text-sm font-medium">
                  <Repeat className="h-3.5 w-3.5" />
                  {t('orders.repeat_weekly')}
                </div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  {t('orders.repeat_weekly_hint')}
                </div>
              </div>
            </label>
          )}
        </Card>

        {/* Delivery (pickup vs delivery) */}
        {delivSettings?.enabled && (
          <Card className="space-y-3">
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={isDelivery}
                onChange={(e) => setIsDelivery(e.target.checked)}
                className="h-4 w-4 accent-primary cursor-pointer"
              />
              <span className="flex items-center gap-1.5 font-semibold">
                <Truck className="h-4 w-4 text-primary" />
                {t('deliv.checkbox')}
              </span>
            </label>

            {!isDelivery && !deliveryAvailable && custCity && (
              <p className="text-xs text-muted-foreground">{t('deliv.no_city')}</p>
            )}

            {isDelivery &&
              (deliveryAvailable ? (
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">{t('deliv.fee_label')}</span>
                  <span className="font-mono font-bold tabular-nums">
                    {effectiveFee === 0 ? t('deliv.free') : `₪${effectiveFee}`}
                  </span>
                </div>
              ) : (
                <Input
                  label={t('deliv.fee_label')}
                  type="number"
                  inputMode="decimal"
                  value={deliveryManualFee}
                  onChange={(e) => setDeliveryManualFee(e.target.value)}
                  placeholder="0"
                />
              ))}
          </Card>
        )}

        {/* Notes & Custom Total */}
        <Card className="space-y-3 p-4">
          <TextArea
            label={t('form.notes')}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t('form.notes_placeholder')}
          />
          <Input
            label={t('form.custom_total')}
            type="number"
            inputMode="decimal"
            value={totalOverride}
            onChange={(e) => setTotalOverride(e.target.value)}
            placeholder="0"
          />
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={dealsEnabled}
              onChange={(e) => setDealsEnabled(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-primary cursor-pointer"
            />
            <div className="flex-1">
              <div className="flex items-center gap-1.5 text-sm font-medium">
                <Tag className="h-3.5 w-3.5" />
                {t('order.deals_label')}
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">{t('order.deals_hint')}</div>
            </div>
          </label>
          {additionsSurcharge > 0 && (
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={additionsCharged}
                onChange={(e) => setAdditionsCharged(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-primary cursor-pointer"
              />
              <div className="flex-1">
                <div className="flex items-center gap-1.5 text-sm font-medium">
                  <Plus className="h-3.5 w-3.5" />
                  {t('order.charge_additions')}
                </div>
                <div className="text-xs text-muted-foreground mt-0.5">{t('order.charge_additions_hint')}</div>
              </div>
            </label>
          )}
        </Card>

        {/* Notify customer (only on create, only if customer has a number on WhatsApp) */}
        {!isEdit && selectedCustomer && ((selectedCustomer as Customer).phones ?? []).some((p) => p.hasWhatsapp !== false) && (
          <label className="flex items-start gap-2.5 cursor-pointer p-2.5 rounded-lg hover:bg-muted/50 transition-colors">
            <input
              type="checkbox"
              checked={notifyCustomer}
              onChange={(e) => setNotifyCustomer(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-primary cursor-pointer"
            />
            <span className="text-sm font-medium">{t('notify.send_whatsapp')}</span>
          </label>
        )}

        {/* Sticky submit footer — stays above the fixed bottom nav, and on the keyboard when it is up */}
        <StickySaveBar className="-mb-4 mt-4">
          {hasPricedItem && (
            <div className="mb-2.5 space-y-1">
              {/* Only when the order will actually be re-priced: on a
                  notes-or-date edit the server keeps the frozen snapshot, so
                  these rows would describe a re-bundle that never happens —
                  under a total that is not this order's total. */}
              {hasDeal && !totalOverride && repriced &&
                livePricing.rows.map((row, idx) => {
                  const f = formatAllocation(row, t);
                  return (
                    <div
                      key={idx}
                      className="flex items-center justify-between text-xs text-muted-foreground"
                    >
                      <span>{f.label}</span>
                      <span className="font-mono tabular-nums">₪{f.amount}</span>
                    </div>
                  );
                })}
              {isDelivery && effectiveFee > 0 && (
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>{t('deliv.fee_label')}</span>
                  <span className="font-mono tabular-nums">₪{effectiveFee}</span>
                </div>
              )}
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">{t('orders.total')}</span>
                <span className="font-mono text-lg font-bold tabular-nums text-primary">
                  ₪{(totalOverride ? Number(totalOverride) : goodsForThisOrder) + effectiveFee}
                </span>
              </div>
            </div>
          )}
          <Button
            className="w-full"
            size="lg"
            disabled={
              !customerId ||
              items.length === 0 ||
              items.some((i) => !i.breadSizeId) ||
              (deliveryType === 'specific_date' && !deliveryDate) ||
              (isNext && deliveryType === 'specific_date' && deliveryDate < minDate)
            }
            loading={submitting}
            onClick={handleSubmit}
          >
            {isNext
              ? t('orders.next_change_save').replace('{date}', nextDate ? formatDayMonth(nextDate) : '…')
              : isEdit
                ? t('form.update_order')
                : t('form.create_order')}
          </Button>
        </StickySaveBar>
      </div>
      {conflict && (
        <NextChangeConflictSheet
          // Moving this week's date moves the next one too, so the date known
          // at load would be wrong in the labels; they say "the next orders".
          date={nextOcc?.date && !movesThisWeek() ? formatDayMonth(nextOcc.date) : null}
          sections={conflict}
          onPick={(follow) => void saveOrder(follow ? conflict : undefined)}
          onClose={() => setConflict(null)}
        />
      )}
    </>
  );
}
