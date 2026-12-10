import { expect } from 'vitest';

/**
 * Feeds a grab history record whose `data` carries a credentialed download URL through a
 * product's `summarizeHistoryRecord` and checks that no URL or credential survives while the
 * diagnostics do. `identity` is the product-specific part of the record (ids, event type).
 */
export function expectHistoryDataDropsUrls<R>(
  summarize: (record: R) => { data?: object },
  identity: object,
): void {
  const record = {
    ...identity,
    date: '2026-04-22T10:00:00Z',
    data: {
      downloadUrl: 'http://prowlarr:9696/1/download?apikey=SECRET&link=x',
      indexer: 'X (Prowlarr)',
      releaseGroup: 'GRP',
      droppedPath: '/downloads/x',
    },
  } as unknown as R;

  const result = summarize(record);
  const text = JSON.stringify(result);

  expect(text).not.toContain('SECRET');
  expect(Object.keys(result.data ?? {}).some((key) => /url$/i.test(key))).toBe(false);
  expect(result.data).toMatchObject({
    indexer: 'X (Prowlarr)',
    releaseGroup: 'GRP',
    droppedPath: '/downloads/x',
  });
}
