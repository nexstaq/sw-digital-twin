/**
 * A reusable triage engine: given a pile of things, rank them by a score the CALLER supplies, explain each rank with
 * plain-language reasons tied to evidence the caller already has (never invented here), and group related items
 * into chains so a person sees "these three things are really one problem" instead of three unrelated rows.
 *
 * Deliberately domain-agnostic: this file knows nothing about findings, severities or attack paths. The security
 * triage (`security/triage.ts`) is one caller; a later triage of something else entirely (health incidents, CI
 * failures, anything shaped like "a lot of things, which ones actually matter") is meant to reuse this file as-is,
 * supplying its own `score` and `groupKey`, rather than this logic being copied and drifting.
 */

export interface ScoredItem<T> {
  id: string;
  item: T;
  score: number;
  /** plain language, highest-weight reason first; never empty */
  reasons: string[];
}

export interface Chain<T> {
  key: string;
  items: ScoredItem<T>[];
  /** the top score among this chain's items: chains are ordered by this */
  score: number;
}

export interface TriageResult<T> {
  /** every item, individually ranked, highest score first, ties broken by id so the order is always the same */
  ranked: ScoredItem<T>[];
  /** only items whose `groupKey` returned something: grouped, each chain ordered internally, chains ordered by top score */
  chains: Chain<T>[];
}

export interface TriageInput<T> {
  items: readonly T[];
  /** a stable, unique identifier for one item: used for deterministic tie-breaking, and as the key for an ungrouped item if the caller wants one */
  id: (item: T) => string;
  /** the score (higher = more important) and the reasons for it, in the caller's own words, citing the caller's own evidence */
  score: (item: T) => { score: number; reasons: string[] };
  /** items sharing a group key are shown together as one chain; null/undefined means "no chain, stands alone" */
  groupKey?: (item: T) => string | null | undefined;
}

export function triage<T>(input: TriageInput<T>): TriageResult<T> {
  const scored: ScoredItem<T>[] = input.items.map((item) => {
    const { score, reasons } = input.score(item);
    return { id: input.id(item), item, score, reasons: reasons.length ? reasons : ["no reason was given"] };
  });

  const byRank = (a: ScoredItem<unknown>, b: ScoredItem<unknown>) => b.score - a.score || a.id.localeCompare(b.id);
  const ranked = [...scored].sort(byRank);

  const groups = new Map<string, ScoredItem<T>[]>();
  if (input.groupKey) {
    for (const s of scored) {
      const key = input.groupKey(s.item);
      if (key) (groups.get(key) ?? groups.set(key, []).get(key)!).push(s);
    }
  }
  const chains: Chain<T>[] = [...groups.entries()]
    .map(([key, items]): Chain<T> => { const sorted = [...items].sort(byRank); return { key, items: sorted, score: sorted[0].score }; })
    .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));

  return { ranked, chains };
}
