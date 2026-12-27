import { MixSection, BakeSection, OrderBlock } from '@/components/print/SheetParts';
import { KitchenSteps } from './KitchenSteps';
import { t } from '@/lib/i18n';
// Type-only: the client bundle must never pull in kitchen-sheet / print-sheet (they reach the database).
import type { KitchenData, KitchenDay } from '@/lib/kitchen-sheet';

const count = (n: number, one: string, many: string) => (n === 1 ? t(one) : t(many).replace('{n}', String(n)));

function DaySheet({ day, showRecipe }: { day: KitchenDay; showRecipe: boolean }) {
  const { sheet } = day;
  const prefix = `${day.key}-`;
  return (
    <section className="sheet day" aria-labelledby={`${prefix}day-h`}>
      <header className="day-head">
        <h2 id={`${prefix}day-h`}>{day.title}</h2>
        <span className="counts">
          {count(sheet.orders.length, 'kitchen.orders_one', 'kitchen.orders_many')} ·{' '}
          {count(sheet.totalLoaves, 'kitchen.items_one', 'kitchen.items_many')}
        </span>
      </header>
      {day.kind === 'asap' && <p className="caveat asap-unset">{t('kitchen.asap_unset')}</p>}
      <KitchenSteps breads={day.steps} idPrefix={prefix} />
      <BakeSection sheet={sheet} idPrefix={prefix} />
      <section className="orders" aria-label={day.title}>
        {/* Every order here bakes on this day (or has none yet, on the בהקדם card), so no
            row repeats a date; the בהקדם ones carry their badge, except on the card of unanswered ones. */}
        {sheet.orders.map((o) => (
          <OrderBlock key={o.id} order={o} showDate={false} showAsap={!sheet.unansweredOnly} compact />
        ))}
      </section>
      {/* Last: the baker scrolls past every order before the mixing weights. */}
      {showRecipe && <MixSection sheet={sheet} idPrefix={prefix} />}
    </section>
  );
}

export function KitchenSheets({ data }: { data: KitchenData }) {
  // Today gets no card when it has no orders, so one line at the top says so;
  // with nothing coming at all, the one "nothing coming" line covers today too.
  const noneToday = data.days.length > 0 && !data.days.some((d) => d.kind === 'today');
  return (
    <main className="kitchen">
      {data.days.length === 0 && <p className="empty">{t('kitchen.nothing_coming')}</p>}
      {noneToday && <p className="empty">{t('kitchen.no_orders_today')}</p>}
      {data.days.map((day) => (
        <DaySheet key={day.key} day={day} showRecipe={data.showRecipe} />
      ))}
    </main>
  );
}
