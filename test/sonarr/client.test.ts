import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createSonarrClient } from '../../src/sonarr/client.js';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const client = createSonarrClient({ baseUrl: 'http://sonarr.test:8989', apiKey: 'k' });
const url = (path: string) => `http://sonarr.test:8989/api/v3${path}`;

describe('SonarrClient', () => {
  it('lists series', async () => {
    server.use(http.get(url('/series'), () => HttpResponse.json([{ id: 1, title: 'Andor' }])));
    await expect(client.listSeries()).resolves.toEqual([{ id: 1, title: 'Andor' }]);
  });

  it('queries one series by tvdb id without the cached library', async () => {
    const seen: Array<string | null> = [];
    server.use(
      http.get(url('/series'), ({ request }) => {
        seen.push(new URL(request.url).searchParams.get('tvdbId'));
        return HttpResponse.json([{ id: 7, tvdbId: 393189 }]);
      }),
    );
    await client.listSeries({ tvdbId: 393189 });
    await expect(client.listSeries({ tvdbId: 393189 })).resolves.toEqual([
      { id: 7, tvdbId: 393189 },
    ]);
    // Both calls reach the arr: an id query never comes from the library cache.
    expect(seen).toEqual(['393189', '393189']);
  });

  it('gets the history of one series', async () => {
    let seen: URL | undefined;
    server.use(
      http.get(url('/history/series'), ({ request }) => {
        seen = new URL(request.url);
        return HttpResponse.json([{ id: 1, seriesId: 7, eventType: 'grabbed' }]);
      }),
    );
    await expect(client.getSeriesHistory(7)).resolves.toHaveLength(1);
    expect(seen?.pathname).toBe('/api/v3/history/series');
    expect(seen?.searchParams.get('seriesId')).toBe('7');
  });

  it('gets one series by id', async () => {
    server.use(http.get(url('/series/7'), () => HttpResponse.json({ id: 7, title: 'Severance' })));
    await expect(client.getSeries(7)).resolves.toMatchObject({ id: 7 });
  });

  it('looks up series by term', async () => {
    let seen: string | null = null;
    server.use(
      http.get(url('/series/lookup'), ({ request }) => {
        seen = new URL(request.url).searchParams.get('term');
        return HttpResponse.json([]);
      }),
    );
    await client.lookupSeries('the expanse');
    expect(seen).toBe('the expanse');
  });

  it('adds a series', async () => {
    let body: unknown;
    server.use(
      http.post(url('/series'), async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ id: 12 }, { status: 201 });
      }),
    );
    await client.addSeries({
      title: 'Andor',
      tvdbId: 404,
      qualityProfileId: 1,
      rootFolderPath: '/tv',
    });
    expect(body).toMatchObject({ tvdbId: 404, rootFolderPath: '/tv' });
  });

  it('deletes a series and forwards the delete options as query params', async () => {
    let params: URLSearchParams | undefined;
    server.use(
      http.delete(url('/series/3'), ({ request }) => {
        params = new URL(request.url).searchParams;
        return new HttpResponse(null, { status: 200 });
      }),
    );
    await client.deleteSeries(3, { deleteFiles: true, addImportListExclusion: false });
    expect(params?.get('deleteFiles')).toBe('true');
    expect(params?.get('addImportListExclusion')).toBe('false');
  });

  it('lists episodes filtered by series and season', async () => {
    let params: URLSearchParams | undefined;
    server.use(
      http.get(url('/episode'), ({ request }) => {
        params = new URL(request.url).searchParams;
        return HttpResponse.json([]);
      }),
    );
    await client.listEpisodes(5, 2);
    expect(params?.get('seriesId')).toBe('5');
    expect(params?.get('seasonNumber')).toBe('2');
  });

  it('monitors episodes with a put body', async () => {
    let body: unknown;
    server.use(
      http.put(url('/episode/monitor'), async ({ request }) => {
        body = await request.json();
        return HttpResponse.json([]);
      }),
    );
    await client.monitorEpisodes([1, 2], true);
    expect(body).toEqual({ episodeIds: [1, 2], monitored: true });
  });

  it('gets the queue as a paged response', async () => {
    server.use(
      http.get(url('/queue'), () =>
        HttpResponse.json({ page: 1, pageSize: 20, totalRecords: 1, records: [{ id: 9 }] }),
      ),
    );
    const queue = await client.getQueue({ page: 1 });
    expect(queue.records).toHaveLength(1);
    expect(queue.totalRecords).toBe(1);
  });

  it('deletes a queue item with removal options', async () => {
    let params: URLSearchParams | undefined;
    server.use(
      http.delete(url('/queue/4'), ({ request }) => {
        params = new URL(request.url).searchParams;
        return new HttpResponse(null, { status: 200 });
      }),
    );
    await client.deleteQueueItem(4, { removeFromClient: true, blocklist: true });
    expect(params?.get('removeFromClient')).toBe('true');
    expect(params?.get('blocklist')).toBe('true');
  });

  it('runs a command', async () => {
    let body: unknown;
    server.use(
      http.post(url('/command'), async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(
          { id: 1, name: 'SeriesSearch', status: 'queued' },
          { status: 201 },
        );
      }),
    );
    const command = await client.runCommand({ name: 'SeriesSearch', seriesId: 3 });
    expect(body).toEqual({ name: 'SeriesSearch', seriesId: 3 });
    expect(command.status).toBe('queued');
  });

  it('lists commands with GET /command and no query', async () => {
    let requested: URL | undefined;
    server.use(
      http.get(url('/command'), ({ request }) => {
        requested = new URL(request.url);
        return HttpResponse.json([{ id: 9, name: 'BulkMoveSeries', status: 'started' }]);
      }),
    );
    await expect(client.listCommands()).resolves.toEqual([
      { id: 9, name: 'BulkMoveSeries', status: 'started' },
    ]);
    expect(requested?.pathname).toBe('/api/v3/command');
    expect(requested?.search).toBe('');
  });

  it('reads system status, health and disk space', async () => {
    server.use(
      http.get(url('/system/status'), () =>
        HttpResponse.json({ appName: 'Sonarr', version: '4.0' }),
      ),
      http.get(url('/health'), () =>
        HttpResponse.json([{ source: 'x', type: 'warning', message: 'm' }]),
      ),
      http.get(url('/diskspace'), () => HttpResponse.json([{ path: '/tv', freeSpace: 1 }])),
    );
    await expect(client.getSystemStatus()).resolves.toMatchObject({ appName: 'Sonarr' });
    await expect(client.getHealth()).resolves.toHaveLength(1);
    await expect(client.getDiskSpace()).resolves.toHaveLength(1);
  });

  it('searches releases by episodeId', async () => {
    let params: URLSearchParams | undefined;
    server.use(
      http.get(url('/release'), ({ request }) => {
        params = new URL(request.url).searchParams;
        return HttpResponse.json([{ guid: 'abc', title: 'Release 1' }]);
      }),
    );
    const releases = await client.searchReleases({ episodeId: 42 });
    expect(params?.get('episodeId')).toBe('42');
    expect(releases).toHaveLength(1);
    expect(releases[0]).toMatchObject({ guid: 'abc', title: 'Release 1' });
  });

  it('searches releases by seriesId and seasonNumber', async () => {
    let params: URLSearchParams | undefined;
    server.use(
      http.get(url('/release'), ({ request }) => {
        params = new URL(request.url).searchParams;
        return HttpResponse.json([]);
      }),
    );
    await client.searchReleases({ seriesId: 7, seasonNumber: 2 });
    expect(params?.get('seriesId')).toBe('7');
    expect(params?.get('seasonNumber')).toBe('2');
  });

  it('grabs a release with guid and indexerId', async () => {
    let body: unknown;
    server.use(
      http.post(url('/release'), async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ guid: 'xyz', title: 'Grabbed Release' }, { status: 200 });
      }),
    );
    const result = await client.grabRelease({ guid: 'xyz', indexerId: 3 });
    expect(body).toEqual({ guid: 'xyz', indexerId: 3 });
    expect(result).toMatchObject({ guid: 'xyz', title: 'Grabbed Release' });
  });

  it('updates a series with moveFiles as a query parameter', async () => {
    let params: URLSearchParams | undefined;
    let body: unknown;
    server.use(
      http.put(url('/series/5'), async ({ request }) => {
        params = new URL(request.url).searchParams;
        body = await request.json();
        return HttpResponse.json({
          id: 5,
          title: 'Test',
          rootFolderPath: '/new',
          monitored: true,
          qualityProfileId: 1,
          tvdbId: 1,
          tags: [],
          seasons: [],
        });
      }),
    );
    await client.updateSeries(
      5,
      {
        id: 5,
        title: 'Test',
        monitored: true,
        qualityProfileId: 1,
        tvdbId: 1,
        tags: [],
        seasons: [],
        year: 2020,
        status: 'continuing',
      },
      { moveFiles: true },
    );
    expect(params?.get('moveFiles')).toBe('true');
    expect(body).toMatchObject({ id: 5, title: 'Test' });
  });

  it('bulk edits series with only provided fields', async () => {
    let body: unknown;
    server.use(
      http.put(url('/series/editor'), async ({ request }) => {
        body = await request.json();
        return HttpResponse.json([{ id: 1 }, { id: 2 }]);
      }),
    );
    const result = await client.bulkEditSeries({
      seriesIds: [1, 2],
      monitored: true,
      qualityProfileId: 3,
    });
    expect(body).toEqual({ seriesIds: [1, 2], monitored: true, qualityProfileId: 3 });
    expect(result).toHaveLength(2);
  });

  it('gets rename preview for a series', async () => {
    let params: URLSearchParams | undefined;
    server.use(
      http.get(url('/rename'), ({ request }) => {
        params = new URL(request.url).searchParams;
        return HttpResponse.json([{ id: 1, existingPath: '/old', newPath: '/new' }]);
      }),
    );
    const result = await client.getRenamePreview(5);
    expect(params?.get('seriesId')).toBe('5');
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: 1 });
  });

  it('gets rename preview for a specific season', async () => {
    let params: URLSearchParams | undefined;
    server.use(
      http.get(url('/rename'), ({ request }) => {
        params = new URL(request.url).searchParams;
        return HttpResponse.json([]);
      }),
    );
    await client.getRenamePreview(5, 2);
    expect(params?.get('seriesId')).toBe('5');
    expect(params?.get('seasonNumber')).toBe('2');
  });

  it('lists root folders with unmapped folders', async () => {
    server.use(
      http.get(url('/rootfolder'), () =>
        HttpResponse.json([
          {
            id: 1,
            path: '/tv',
            accessible: true,
            unmappedFolders: [
              { name: 'NewSeries', path: '/tv/NewSeries', relativePath: 'NewSeries' },
            ],
          },
        ]),
      ),
    );
    const folders = await client.listRootFolders();
    expect(folders).toHaveLength(1);
    expect(folders[0]?.unmappedFolders).toHaveLength(1);
    expect(folders[0]?.unmappedFolders?.[0]).toMatchObject({ name: 'NewSeries' });
  });

  it('getEpisodeFile hits GET /episodefile/{id}', async () => {
    let path: string | undefined;
    server.use(
      http.get(url('/episodefile/9'), ({ request }) => {
        path = new URL(request.url).pathname;
        return HttpResponse.json({ id: 9 });
      }),
    );
    expect(await client.getEpisodeFile(9)).toEqual({ id: 9 });
    expect(path).toBe('/api/v3/episodefile/9');
  });

  describe('destructive requests on the wire', () => {
    /** Records method, path and every query value of each request that reaches msw. */
    function capture(method: 'delete' | 'put', path: string) {
      const seen: { method: string; path: string; query: Record<string, string> }[] = [];
      server.use(
        http[method](url(path), ({ request }) => {
          const target = new URL(request.url);
          seen.push({
            method: request.method,
            path: target.pathname,
            query: Object.fromEntries(target.searchParams),
          });
          return new HttpResponse(null, { status: 200 });
        }),
      );
      return seen;
    }

    it('deleteQueueItem sends removeFromClient=false and blocklist=false explicitly', async () => {
      const seen = capture('delete', '/queue/4');
      await client.deleteQueueItem(4, { removeFromClient: false, blocklist: false });
      expect(seen).toEqual([
        {
          method: 'DELETE',
          path: '/api/v3/queue/4',
          query: { removeFromClient: 'false', blocklist: 'false' },
        },
      ]);
    });

    it('deleteEpisodeFile hits DELETE /episodefile/{id} with no query', async () => {
      const seen = capture('delete', '/episodefile/9');
      await client.deleteEpisodeFile(9);
      expect(seen).toEqual([{ method: 'DELETE', path: '/api/v3/episodefile/9', query: {} }]);
    });

    it('deleteBlocklistItem hits DELETE /blocklist/{id} with no query', async () => {
      const seen = capture('delete', '/blocklist/5');
      await client.deleteBlocklistItem(5);
      expect(seen).toEqual([{ method: 'DELETE', path: '/api/v3/blocklist/5', query: {} }]);
    });

    it('deleteSeries sends deleteFiles=false and addImportListExclusion=false explicitly', async () => {
      const seen = capture('delete', '/series/3');
      await client.deleteSeries(3, { deleteFiles: false, addImportListExclusion: false });
      expect(seen).toEqual([
        {
          method: 'DELETE',
          path: '/api/v3/series/3',
          query: { deleteFiles: 'false', addImportListExclusion: 'false' },
        },
      ]);
    });

    it('updateSeries sends moveFiles=false explicitly and nothing when it is omitted', async () => {
      const seen = capture('put', '/series/5');
      const payload = { id: 5, title: 'Andor' } as Parameters<typeof client.updateSeries>[1];
      await client.updateSeries(5, payload, { moveFiles: false });
      await client.updateSeries(5, payload);
      expect(seen).toEqual([
        { method: 'PUT', path: '/api/v3/series/5', query: { moveFiles: 'false' } },
        { method: 'PUT', path: '/api/v3/series/5', query: {} },
      ]);
    });

    it('bulkEditSeries hits PUT /series/editor with no query', async () => {
      const seen = capture('put', '/series/editor');
      await client.bulkEditSeries({ seriesIds: [1], monitored: false });
      expect(seen).toEqual([{ method: 'PUT', path: '/api/v3/series/editor', query: {} }]);
    });

    it('monitorEpisodes hits PUT /episode/monitor with no query', async () => {
      const seen = capture('put', '/episode/monitor');
      await client.monitorEpisodes([1], false);
      expect(seen).toEqual([{ method: 'PUT', path: '/api/v3/episode/monitor', query: {} }]);
    });
  });
});
