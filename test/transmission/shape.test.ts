import { describe, expect, it } from 'vitest';
import { summarizeTorrentDetail } from '../../src/transmission/shape.js';

describe('summarizeTorrentDetail', () => {
  it('adds directory, labels, dates and sizes to the list summary', () => {
    const detail = summarizeTorrentDetail({
      hashString: 'h',
      name: 'n',
      status: 4,
      percentDone: 0.5,
      downloadDir: '/dl',
      labels: ['tv'],
      leftUntilDone: 10,
      peersSendingToUs: 2,
      addedDate: 1_700_000_000,
      doneDate: 0,
    });
    expect(detail).toMatchObject({
      hash: 'h',
      status: 'downloading',
      percentDone: 50,
      downloadDir: '/dl',
      labels: ['tv'],
      leftUntilDone: 10,
      peersSendingToUs: 2,
      addedAt: '2023-11-14T22:13:20.000Z',
      doneAt: undefined,
      trackers: [],
    });
  });

  it('maps each tracker, dropping empty results, unknown times and negative counts', () => {
    const { trackers } = summarizeTorrentDetail({
      trackerStats: [
        {
          host: 'a.test',
          lastAnnounceResult: 'Success',
          lastAnnounceSucceeded: true,
          lastAnnounceTime: 1_700_000_000,
          seederCount: 5,
          leecherCount: 0,
        },
        {
          host: 'b.test',
          lastAnnounceResult: '',
          lastAnnounceSucceeded: false,
          lastAnnounceTime: 0,
          seederCount: -1,
          leecherCount: -1,
        },
        { host: 'c.test' },
      ],
    });
    expect(trackers).toEqual([
      {
        host: 'a.test',
        lastAnnounceResult: 'Success',
        lastAnnounceSucceeded: true,
        lastAnnounceAt: '2023-11-14T22:13:20.000Z',
        seeders: 5,
        leechers: 0,
      },
      {
        host: 'b.test',
        lastAnnounceResult: undefined,
        lastAnnounceSucceeded: false,
        lastAnnounceAt: undefined,
        seeders: undefined,
        leechers: undefined,
      },
      {
        host: 'c.test',
        lastAnnounceResult: undefined,
        lastAnnounceSucceeded: undefined,
        lastAnnounceAt: undefined,
        seeders: undefined,
        leechers: undefined,
      },
    ]);
  });
});
