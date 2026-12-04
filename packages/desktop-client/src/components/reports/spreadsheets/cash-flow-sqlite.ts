import { readAstroReport, reuseAstroBudgetRead } from '#astro-budget-cache';

export type CashFlowBucket = {
  date: string;
  isTransfer: string | null;
  amount: number;
};

export type CashFlowData = [number, CashFlowBucket[], CashFlowBucket[]];

export async function readHostedCashFlow(
  start: string,
  end: string,
  monthly: boolean,
) {
  const path = (unit: string) =>
    `/api/budget/report-cash-flow?${new URLSearchParams({ start, end, unit })}`;
  if (
    monthly &&
    new URLSearchParams(window.location.search).get('cashFlowSqlite') === '1'
  ) {
    try {
      return await reuseAstroBudgetRead(`sqlite:${path('month')}`, async () => {
        // Only daily totals are fetched: no payees, notes or transaction IDs.
        const daily = await readAstroReport<CashFlowData>(path('day'));
        return groupInWorker(daily);
      });
    } catch {
      // Optional optimization: the existing D1 report remains available.
    }
  }
  return readAstroReport<CashFlowData>(path(monthly ? 'month' : 'day'));
}

async function groupInWorker(data: CashFlowData) {
  const worker = new Worker(
    new URL('./cash-flow-sqlite.worker.ts', import.meta.url),
    { type: 'module' },
  );
  let timer: number | undefined;
  try {
    return await new Promise<CashFlowData>((resolve, reject) => {
      timer = window.setTimeout(
        () => reject(new Error('SQLite report timed out')),
        5000,
      );
      worker.onmessage = (event: MessageEvent<CashFlowData | null>) => {
        if (event.data) resolve(event.data);
        else reject(new Error('SQLite report failed'));
      };
      worker.onerror = () => reject(new Error('SQLite worker failed'));
      worker.onmessageerror = () =>
        reject(new Error('SQLite worker reply could not be read'));
      worker.postMessage(data);
    });
  } finally {
    window.clearTimeout(timer);
    worker.terminate();
  }
}
