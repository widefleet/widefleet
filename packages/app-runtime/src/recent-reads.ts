/** Only settled reads can outlive the request that owns their I/O. */
export const recentReads = <T>(lifetime: number) => {
  const entries = new Map<string, { value: T; until: number }>();

  return async (key: string, read: () => Promise<T>) => {
    const started = Date.now();
    const kept = entries.get(key);

    if (kept && kept.until > started) return kept.value;
    const value = await read();
    const finished = Date.now();
    const until = started + lifetime;

    for (const [entry, item] of entries) if (item.until <= finished) entries.delete(entry);

    // A concurrent request may have started later and already filled the cache.
    const current = entries.get(key);

    if (until > finished && (!current || current.until < until)) entries.set(key, { value, until });

    return value;
  };
};
