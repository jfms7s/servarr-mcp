import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { createRadarrClient } from '../../src/radarr/client.js';
import { createSonarrClient } from '../../src/sonarr/client.js';
import { useMswServer } from '../helpers/msw.js';

const server = useMswServer();

const radarr = createRadarrClient({ baseUrl: 'http://radarr.test:7878', apiKey: 'k' });
const sonarr = createSonarrClient({ baseUrl: 'http://sonarr.test:8989', apiKey: 'k' });

/** Records method, path and every query value of each request that reaches msw. */
function capture(origin: string, method: 'delete' | 'put', path: string) {
  const seen: { method: string; path: string; query: Record<string, string> }[] = [];
  server.use(
    http[method](`${origin}/api/v3${path}`, ({ request }) => {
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

/** What differs between the Sonarr and Radarr clients: method names, paths and option keys. */
interface Case {
  label: string;
  origin: string;
  fileMethod: string;
  filePath: string;
  deleteFile: (id: number) => Promise<unknown>;
  parentMethod: string;
  parentPath: string;
  parentQuery: Record<string, string>;
  deleteParent: () => Promise<unknown>;
  updateMethod: string;
  updateParentPath: string;
  update: (moveFiles?: boolean) => Promise<unknown>;
  bulkMethod: string;
  bulkEdit: () => Promise<unknown>;
  deleteQueueItem: () => Promise<unknown>;
  deleteBlocklistItem: () => Promise<unknown>;
}

const movie = { id: 5, title: 'Dune' } as Parameters<typeof radarr.updateMovie>[1];
const series = { id: 5, title: 'Andor' } as Parameters<typeof sonarr.updateSeries>[1];

const cases: Case[] = [
  {
    label: 'RadarrClient',
    origin: 'http://radarr.test:7878',
    fileMethod: 'deleteMovieFile',
    filePath: 'moviefile',
    deleteFile: (id) => radarr.deleteMovieFile(id),
    parentMethod: 'deleteMovie',
    parentPath: 'movie',
    parentQuery: { deleteFiles: 'false', addImportExclusion: 'false' },
    deleteParent: () => radarr.deleteMovie(3, { deleteFiles: false, addImportExclusion: false }),
    updateMethod: 'updateMovie',
    updateParentPath: 'movie',
    update: (moveFiles) =>
      moveFiles === undefined
        ? radarr.updateMovie(5, movie)
        : radarr.updateMovie(5, movie, { moveFiles }),
    bulkMethod: 'bulkEditMovies',
    bulkEdit: () => radarr.bulkEditMovies({ movieIds: [1], monitored: false }),
    deleteQueueItem: () => radarr.deleteQueueItem(4, { removeFromClient: false, blocklist: false }),
    deleteBlocklistItem: () => radarr.deleteBlocklistItem(5),
  },
  {
    label: 'SonarrClient',
    origin: 'http://sonarr.test:8989',
    fileMethod: 'deleteEpisodeFile',
    filePath: 'episodefile',
    deleteFile: (id) => sonarr.deleteEpisodeFile(id),
    parentMethod: 'deleteSeries',
    parentPath: 'series',
    parentQuery: { deleteFiles: 'false', addImportListExclusion: 'false' },
    deleteParent: () =>
      sonarr.deleteSeries(3, { deleteFiles: false, addImportListExclusion: false }),
    updateMethod: 'updateSeries',
    updateParentPath: 'series',
    update: (moveFiles) =>
      moveFiles === undefined
        ? sonarr.updateSeries(5, series)
        : sonarr.updateSeries(5, series, { moveFiles }),
    bulkMethod: 'bulkEditSeries',
    bulkEdit: () => sonarr.bulkEditSeries({ seriesIds: [1], monitored: false }),
    deleteQueueItem: () => sonarr.deleteQueueItem(4, { removeFromClient: false, blocklist: false }),
    deleteBlocklistItem: () => sonarr.deleteBlocklistItem(5),
  },
];

describe.each(cases)('$label destructive requests on the wire', (c) => {
  it('deleteQueueItem sends removeFromClient=false and blocklist=false explicitly', async () => {
    const seen = capture(c.origin, 'delete', '/queue/4');
    await c.deleteQueueItem();
    expect(seen).toEqual([
      {
        method: 'DELETE',
        path: '/api/v3/queue/4',
        query: { removeFromClient: 'false', blocklist: 'false' },
      },
    ]);
  });

  it(`${c.fileMethod} hits DELETE /${c.filePath}/{id} with no query`, async () => {
    const seen = capture(c.origin, 'delete', `/${c.filePath}/9`);
    await c.deleteFile(9);
    expect(seen).toEqual([{ method: 'DELETE', path: `/api/v3/${c.filePath}/9`, query: {} }]);
  });

  it('deleteBlocklistItem hits DELETE /blocklist/{id} with no query', async () => {
    const seen = capture(c.origin, 'delete', '/blocklist/5');
    await c.deleteBlocklistItem();
    expect(seen).toEqual([{ method: 'DELETE', path: '/api/v3/blocklist/5', query: {} }]);
  });

  it(`${c.parentMethod} sends ${Object.keys(c.parentQuery).join('=false and ')}=false explicitly`, async () => {
    const seen = capture(c.origin, 'delete', `/${c.parentPath}/3`);
    await c.deleteParent();
    expect(seen).toEqual([
      { method: 'DELETE', path: `/api/v3/${c.parentPath}/3`, query: c.parentQuery },
    ]);
  });

  it(`${c.updateMethod} sends moveFiles=false explicitly and nothing when it is omitted`, async () => {
    const seen = capture(c.origin, 'put', `/${c.updateParentPath}/5`);
    await c.update(false);
    await c.update();
    expect(seen).toEqual([
      { method: 'PUT', path: `/api/v3/${c.updateParentPath}/5`, query: { moveFiles: 'false' } },
      { method: 'PUT', path: `/api/v3/${c.updateParentPath}/5`, query: {} },
    ]);
  });

  it(`${c.bulkMethod} hits PUT /${c.updateParentPath}/editor with no query`, async () => {
    const seen = capture(c.origin, 'put', `/${c.updateParentPath}/editor`);
    await c.bulkEdit();
    expect(seen).toEqual([
      { method: 'PUT', path: `/api/v3/${c.updateParentPath}/editor`, query: {} },
    ]);
  });
});

describe('SonarrClient destructive requests on the wire (episodes)', () => {
  it('monitorEpisodes hits PUT /episode/monitor with no query', async () => {
    const seen = capture('http://sonarr.test:8989', 'put', '/episode/monitor');
    await sonarr.monitorEpisodes([1], false);
    expect(seen).toEqual([{ method: 'PUT', path: '/api/v3/episode/monitor', query: {} }]);
  });
});
