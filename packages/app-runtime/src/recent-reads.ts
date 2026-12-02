/**
 * Reads kept per key for `lifetime` milliseconds from the start of each read. Only
 * settled reads are kept: a pending read belongs to the request that started it. A
 * failed read is not kept. Expired entries are dropped on each read, so the map holds
 * only the keys read within the last `lifetime`.
 */
export const recentReads = <T>(lifetime: number) => {
  const entries = new Map<string, { value: T; until: number }>();

  return async (key: string, read: () => Promise<T>) => {
    const started = Date.now();
    const kept = entries.get(key);

    if (kept && kept.until > started) return kept.value;
    const value = await read();

    for (const [entry, { until }] of entries) if (until <= started) entries.delete(entry);
    entries.set(key, { value, until: started + lifetime });

    return value;
  };
};
