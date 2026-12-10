import { describe, expect, it } from 'vitest';
import { DUNE, movie, request, trace, stage, clientsFor } from './trace-fixtures.js';

describe('servarr_trace_title request stage', () => {
  it('a failed request whose title is on disk is not flagged', async () => {
    const clients = clientsFor({ movies: [movie({ hasFile: true })], requests: [request(4)] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')).toEqual({
      stage: 'request',
      ok: true,
      detail:
        'request 5 by Ana marked failed 2026-10-31 in Overseerr, media processing, ' +
        'but the title is on disk; nothing to retry',
    });
    expect(result.firstBrokenLink).toBeNull();
  });

  it('a failed request with nothing on disk is flagged', async () => {
    const clients = clientsFor({ requests: [request(4)] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('request');
    expect(stage(result, 'request')?.detail).toContain('overseerr_retry_request retries it');
  });

  it('names the other pending, declined or failed requests next to the newest', async () => {
    const clients = clientsFor({
      requests: [
        request(1, { id: 3, createdAt: '2026-09-01T10:00:00Z' }),
        request(2, { id: 6, createdAt: '2026-11-01T10:00:00Z' }),
        request(3, { id: 4, createdAt: '2026-09-02T10:00:00Z' }),
        request(5, { id: 2, createdAt: '2026-08-01T10:00:00Z' }),
        request(2, { id: 1, createdAt: '2026-07-01T10:00:00Z' }),
      ],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe(
      'request 6 by Ana approved 2026-10-31, media processing; ' +
        'also 2 other requests: request 3 pending approval, request 4 declined',
    );
  });

  it('rejects a mediaType that contradicts the Overseerr request', async () => {
    const clients = clientsFor();
    await expect(trace(clients, { overseerrRequestId: 5, mediaType: 'tv' })).rejects.toThrow(
      'mediaType tv does not match Overseerr request 5, which is a movie request',
    );
    expect(clients.radarr.listMovies).not.toHaveBeenCalled();
  });

  it('accepts a mediaType that agrees with the Overseerr request', async () => {
    const clients = clientsFor({ movies: [movie({ hasFile: true })] });
    const result = await trace(clients, { overseerrRequestId: 5, mediaType: 'movie' });
    expect(result.mediaType).toBe('movie');
  });
});

describe('servarr_trace_title request wording', () => {
  it('names a request by its username, with no media status', async () => {
    const clients = clientsFor();
    clients.overseerr.getMovie.mockResolvedValue({
      id: DUNE,
      title: 'Dune',
      mediaInfo: {
        id: 1,
        tmdbId: DUNE,
        requests: [request(2, { requestedBy: { id: 2, username: 'ana' }, media: undefined })],
      },
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe('request 5 by ana approved 2026-10-31');
  });

  it('a request nobody is named on carries no requester', async () => {
    const clients = clientsFor({ requests: [request(2, { requestedBy: undefined })] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe(
      'request 5 approved 2026-10-31, media processing',
    );
  });

  it('an unknown request or media status is printed as its number', async () => {
    const clients = clientsFor({ requests: [request(9, { media: undefined })] });
    clients.overseerr.getMovie.mockResolvedValue({
      id: DUNE,
      title: 'Dune',
      mediaInfo: { id: 1, tmdbId: DUNE, status: 42, requests: [request(9, { media: undefined })] },
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')).toEqual({
      stage: 'request',
      ok: true,
      detail: 'request 5 by Ana status 9 2026-10-31, media 42',
    });
  });

  it('the media status of the request itself is used when the media info has none', async () => {
    const clients = clientsFor();
    clients.overseerr.getMovie.mockResolvedValue({
      id: DUNE,
      title: 'Dune',
      mediaInfo: { id: 1, tmdbId: DUNE, requests: [request(2)] },
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe(
      'request 5 by Ana approved 2026-10-31, media processing',
    );
  });

  it('says "other request" for a single older one and keeps a failed one', async () => {
    const clients = clientsFor({
      requests: [
        request(2, { id: 6, createdAt: '2026-11-01T10:00:00Z' }),
        request(4, { id: 3, createdAt: '2026-09-01T10:00:00Z' }),
      ],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe(
      'request 6 by Ana approved 2026-10-31, media processing; ' +
        'also 1 other request: request 3 failed',
    );
  });

  it('a pending request names its approval route and any older request', async () => {
    const clients = clientsFor({
      requests: [
        request(1, { id: 8, createdAt: '2026-11-01T10:00:00Z' }),
        request(3, { id: 3, createdAt: '2026-09-01T10:00:00Z' }),
      ],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe(
      'request 8 by Ana pending approval since 2026-11-01; approve it with ' +
        'overseerr_update_request_status; also 1 other request: request 3 declined',
    );
  });

  it('a declined request names the day it was declined', async () => {
    const clients = clientsFor({ requests: [request(3)] });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')).toEqual({
      stage: 'request',
      ok: false,
      detail: 'request 5 by Ana declined 2026-10-31',
    });
  });

  it('a request with no dates reads as an unknown date', async () => {
    const clients = clientsFor({
      requests: [request(2, { updatedAt: undefined, requestedBy: undefined })],
    });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe(
      'request 5 approved unknown date, media processing',
    );
  });
});
