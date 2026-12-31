/**
 * Phase 5.5c: pure helpers for the definition-dependent SEO metrics. The queries stay in
 * SeoService; these only combine their results.
 */

/** Fixed English month labels (not locale-dependent), as the dashboard trend shows them. */
export const SEO_MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/**
 * part / whole as a percentage, rounded to one decimal place and capped at 100. A zero or
 * negative whole has no defined percentage: null (the no-data value), never 0 or 100.
 */
export function seoPercentage(part: number, whole: number): number | null {
  if (!(whole > 0)) return null;
  return Math.min(100, Math.round((part / whole) * 1000) / 10);
}

/** Approved activity of one executive on one website for one activity type (item counts). */
export type SeoItemTotal = {
  executive_id: number;
  website_id: number;
  activity_type_id: number;
  count: number;
};

/**
 * Joins item counts grouped by (work_log_id, activity_type_id) to their logs' executive and
 * website. A group whose log is not in `logs` (the same approved, same-period filter) is left out.
 */
export function seoItemTotals(
  logs: { id: number; executive_id: number; website_id: number }[],
  itemGroups: {
    work_log_id: number;
    activity_type_id: number;
    _sum: { count: number | null };
  }[],
): SeoItemTotal[] {
  const logById = new Map(logs.map((log) => [log.id, log]));
  const totals: SeoItemTotal[] = [];
  for (const group of itemGroups) {
    const log = logById.get(group.work_log_id);
    if (!log) continue;
    totals.push({
      executive_id: log.executive_id,
      website_id: log.website_id,
      activity_type_id: group.activity_type_id,
      count: group._sum.count ?? 0,
    });
  }
  return totals;
}

/**
 * Approved matching activity per target (item counts of the target's activity type, by the
 * target's executive):
 * - a website-specific target counts only activity on that website;
 * - a no-website target is its own category, counting the executive's matching activity on any
 *   website. It is never added to, or taken from, a website-specific target.
 */
export function seoTargetAchieved(
  targets: {
    executive_id: number;
    website_id: number | null;
    activity_type_id: number;
  }[],
  totals: SeoItemTotal[],
): number[] {
  const onWebsite = new Map<string, number>();
  const anyWebsite = new Map<string, number>();
  const add = (map: Map<string, number>, key: string, count: number) =>
    map.set(key, (map.get(key) ?? 0) + count);
  for (const t of totals) {
    add(
      onWebsite,
      `${t.executive_id}:${t.activity_type_id}:${t.website_id}`,
      t.count,
    );
    add(anyWebsite, `${t.executive_id}:${t.activity_type_id}`, t.count);
  }
  return targets.map((target) =>
    target.website_id == null
      ? (anyWebsite.get(`${target.executive_id}:${target.activity_type_id}`) ??
        0)
      : (onWebsite.get(
          `${target.executive_id}:${target.activity_type_id}:${target.website_id}`,
        ) ?? 0),
  );
}

/**
 * Overall target completion: each target's approved matching activity, capped at its own target,
 * summed and divided by the summed targets. Targets with no positive count are left out; with none
 * left there is no completion figure (null).
 */
export function seoTargetCompletion(
  targets: { target_count: number }[],
  achieved: number[],
): number | null {
  let done = 0;
  let goal = 0;
  targets.forEach((target, i) => {
    if (!(target.target_count > 0)) return;
    goal += target.target_count;
    done += Math.min(achieved[i] ?? 0, target.target_count);
  });
  return seoPercentage(done, goal);
}
