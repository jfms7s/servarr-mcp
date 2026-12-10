import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { apiBase, commandList, useArrWire, type ArrProduct } from './wire-harness.js';

// The guarded wide-reaching tools wired to the real client: what is asserted is whether a
// request reaches the server at all, and what it carries when it does.

const { server, wire, call } = useArrWire();

/** What differs between Sonarr and Radarr in these cases: tool names, ids, paths and fixtures. */
interface Case {
  product: ArrProduct;
  label: string;
  runTool: string;
  missingSearch: string;
  targetedSearch: string;
  targetedIds: Record<string, number[] | number>;
  updateTool: string;
  updateIdArg: string;
  bulkTool: string;
  bulkIdsArg: string;
  entityPath: string;
  entity: object;
}

const cases: Case[] = [
  {
    product: 'radarr',
    label: 'Radarr',
    runTool: 'radarr_run_command',
    missingSearch: 'MissingMoviesSearch',
    targetedSearch: 'MoviesSearch',
    targetedIds: { movieIds: [3] },
    updateTool: 'radarr_update_movie',
    updateIdArg: 'movieId',
    bulkTool: 'radarr_bulk_edit_movies',
    bulkIdsArg: 'movieIds',
    entityPath: 'movie',
    entity: {
      id: 3,
      title: 'Dune',
      path: '/movies/Dune (2021)',
      rootFolderPath: '/movies',
      folderName: 'Dune (2021)',
    },
  },
  {
    product: 'sonarr',
    label: 'Sonarr',
    runTool: 'sonarr_run_command',
    missingSearch: 'MissingEpisodeSearch',
    targetedSearch: 'SeriesSearch',
    targetedIds: { seriesId: 3 },
    updateTool: 'sonarr_update_series',
    updateIdArg: 'seriesId',
    bulkTool: 'sonarr_bulk_edit_series',
    bulkIdsArg: 'seriesIds',
    entityPath: 'series',
    entity: { id: 3, title: 'Show', path: '/tv/Show', rootFolderPath: '/tv', folder: 'Show' },
  },
];

describe.each(cases)('$runTool library-wide missing search', (c) => {
  const base = apiBase(c.product);
  const runCommand = c.runTool;

  beforeEach(() => {
    server.use(http.get(`${base}/command`, () => HttpResponse.json([])));
  });

  it('without confirm, previews the missing count and sends no command', async () => {
    server.use(
      http.get(`${base}/wanted/missing`, () =>
        HttpResponse.json({ page: 1, pageSize: 1, totalRecords: 42, records: [] }),
      ),
    );
    const result = await call(c.product, runCommand, { name: c.missingSearch });
    expect(result).toEqual({
      wouldRun: { command: c.missingSearch, missingCount: 42 },
      confirmRequired: true,
    });
    expect(wire).toEqual([
      { method: 'GET', path: '/api/v3/wanted/missing', query: { page: '1', pageSize: '1' } },
    ]);
  });

  it('with confirm: false, still previews and sends no command', async () => {
    server.use(
      http.get(`${base}/wanted/missing`, () =>
        HttpResponse.json({ page: 1, pageSize: 1, totalRecords: 0, records: [] }),
      ),
    );
    const result = await call(c.product, runCommand, { name: c.missingSearch, confirm: false });
    expect(result).toMatchObject({ confirmRequired: true });
    expect(wire.filter((r) => r.path === '/api/v3/command')).toEqual([]);
  });

  it('with confirm: true, posts the command once without a confirm key', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post(`${base}/command`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ id: 7, name: c.missingSearch, status: 'queued' });
      }),
    );
    await call(c.product, runCommand, { name: c.missingSearch, confirm: true });
    expect(wire).toEqual([{ method: 'POST', path: '/api/v3/command', query: {} }]);
    expect(bodies).toEqual([{ name: c.missingSearch }]);
  });

  it(`a targeted ${c.targetedSearch} needs no confirm and never sends one`, async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post(`${base}/command`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ id: 8, name: c.targetedSearch, status: 'queued' });
      }),
    );
    await call(c.product, runCommand, {
      name: c.targetedSearch,
      ...c.targetedIds,
      confirm: true,
    });
    expect(wire).toEqual([{ method: 'POST', path: '/api/v3/command', query: {} }]);
    expect(bodies).toEqual([{ name: c.targetedSearch, ...c.targetedIds }]);
  });
});

describe.each(cases)('$label root-folder changes require an explicit moveFiles', (c) => {
  const base = apiBase(c.product);
  const entityUrl = `${base}/${c.entityPath}/3`;
  const editorUrl = `${base}/${c.entityPath}/editor`;
  const entityWire = `/api/v3/${c.entityPath}/3`;
  const editorWire = { method: 'PUT', path: `/api/v3/${c.entityPath}/editor`, query: {} };

  // The command queue the file-moving tools read before and after a move; empty here.
  beforeEach(() => {
    server.use(http.get(`${base}/command`, () => HttpResponse.json([])));
  });

  const serveEntity = () =>
    server.use(
      http.get(entityUrl, () => HttpResponse.json(c.entity)),
      http.put(entityUrl, async ({ request }) => HttpResponse.json(await request.json())),
    );

  it(`${c.updateTool} rejects rootFolderPath without moveFiles before any request`, async () => {
    await expect(
      call(c.product, c.updateTool, { [c.updateIdArg]: 3, rootFolderPath: '/archive' }),
    ).rejects.toThrow(/moveFiles: true.*moveFiles: false/s);
    expect(wire).toEqual([]);
  });

  it.each([true, false])(`${c.updateTool} sends moveFiles=%s when given`, async (moveFiles) => {
    serveEntity();
    await call(c.product, c.updateTool, {
      [c.updateIdArg]: 3,
      rootFolderPath: '/archive',
      moveFiles,
    });
    expect(wire).toEqual([
      { method: 'GET', path: entityWire, query: {} },
      // A file move is queued in the background, so the command queue is read around the PUT.
      ...(moveFiles ? [commandList] : []),
      { method: 'PUT', path: entityWire, query: { moveFiles: String(moveFiles) } },
      ...(moveFiles ? [commandList] : []),
    ]);
  });

  it(`${c.updateTool} without rootFolderPath does not need moveFiles`, async () => {
    serveEntity();
    await call(c.product, c.updateTool, { [c.updateIdArg]: 3, monitored: false });
    expect(wire.map((r) => r.method)).toEqual(['GET', 'PUT']);
  });

  it(`${c.bulkTool} rejects rootFolderPath without moveFiles before any request`, async () => {
    await expect(
      call(c.product, c.bulkTool, { [c.bulkIdsArg]: [1, 2], rootFolderPath: '/archive' }),
    ).rejects.toThrow(/moveFiles: true.*moveFiles: false/s);
    expect(wire).toEqual([]);
  });

  it.each([true, false])(`${c.bulkTool} sends moveFiles=%s when given`, async (moveFiles) => {
    const bodies: unknown[] = [];
    server.use(
      http.put(editorUrl, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json([]);
      }),
    );
    await call(c.product, c.bulkTool, {
      [c.bulkIdsArg]: [1, 2],
      rootFolderPath: '/archive',
      moveFiles,
    });
    expect(wire).toEqual(moveFiles ? [commandList, editorWire, commandList] : [editorWire]);
    expect(bodies).toEqual([{ [c.bulkIdsArg]: [1, 2], rootFolderPath: '/archive', moveFiles }]);
  });

  it(`${c.bulkTool} without rootFolderPath does not need moveFiles`, async () => {
    server.use(http.put(editorUrl, () => HttpResponse.json([])));
    await call(c.product, c.bulkTool, { [c.bulkIdsArg]: [1, 2], monitored: false });
    expect(wire).toEqual([editorWire]);
  });
});
