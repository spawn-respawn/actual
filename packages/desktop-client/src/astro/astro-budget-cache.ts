type Entry = {
  result: Promise<unknown>;
  expiresAt: number;
};

const maxEntries = 64;
const freshnessMs = 15_000;

// Only lives in the current tab. Never persist authenticated budget data.
const reads = new Map<string, Entry>();

export function clearAstroBudgetReads() {
  reads.clear();
}

export function reuseAstroBudgetRead<T>(key: string, load: () => Promise<T>) {
  const cached = reads.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    reads.delete(key);
    reads.set(key, cached);
    return cached.result as Promise<T>;
  }
  reads.delete(key);
  const entry: Entry = {
    expiresAt: Infinity,
    result: Promise.resolve().then(load),
  };
  reads.set(key, entry);
  if (reads.size > maxEntries) {
    const oldest = reads.keys().next();
    if (!oldest.done) reads.delete(oldest.value);
  }
  void entry.result.then(
    () => {
      entry.expiresAt = Date.now() + freshnessMs;
    },
    () => {
      if (reads.get(key) === entry) reads.delete(key);
    },
  );
  return entry.result as Promise<T>;
}

export function readAstroReport<T>(path: string) {
  return reuseAstroBudgetRead(path, async () => {
    const response = await fetch(path);
    if (!response.ok) {
      throw new Error(`Could not load report (${response.status})`);
    }
    const body: { data: T } = await response.json();
    return body.data;
  });
}
