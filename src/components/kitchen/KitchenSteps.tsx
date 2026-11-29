import { t } from '@/lib/i18n';
// Type-only: the client bundle must never pull in kitchen-sheet (it reaches the database).
import type { KitchenBreadSteps } from '@/lib/kitchen-sheet';

/**
 * The "don't forget" box at the top of a kitchen day: for each bread baked that
 * day, its steps in order, the step large and its purpose softer under it.
 * Kitchen only (the printed sheet has none), so it lives here and not in
 * SheetParts. Renders nothing for a day without stepped breads.
 */
export function KitchenSteps({ breads, idPrefix }: { breads: KitchenBreadSteps[]; idPrefix: string }) {
  if (breads.length === 0) return null;
  return (
    <section className="steps" aria-labelledby={`${idPrefix}steps-h`}>
      <h2 className="steps-title" id={`${idPrefix}steps-h`}>
        {t('kitchen.steps_title')}
      </h2>
      {breads.map((bread) => (
        <div key={bread.breadTypeId} className="steps-bread">
          <h3>{bread.name}</h3>
          <ol className="steps-list">
            {bread.steps.map((s, i) => (
              <li key={i}>
                <span className="steps-do">{s.step}</span>
                <span className="steps-why">{s.purpose}</span>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </section>
  );
}
