import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { apiBase, useArrWire, type ArrProduct } from './wire-harness.js';

// The destructive tools wired to the real client, so the request that reaches the
// server is what is asserted, not what the tool hands to a mocked client.

const { server, wire, call, handlerOf } = useArrWire();
const ok = () => new HttpResponse(null, { status: 200 });

/** What differs between Sonarr and Radarr in these cases: tool names, ids, paths and fixtures. */
interface Case {
  product: ArrProduct;
  label: string;
  fileTool: string;
  fileNoun: string;
  fileIdArg: string;
  filePath: string;
  fileBody: object;
  parentTool: string;
  parentIdArg: string;
  parentPath: string;
  exclusionNoun: string;
  parentQuery: Record<string, string>;
  importTool: string;
  importFolder: string;
  scanName: string;
  filePrefix: string;
  candidate: Record<string, unknown>;
  previewSummary: Record<string, unknown>;
}

const radarrCandidate = {
  id: 21,
  path: '/downloads/Movie.1999/Movie.1999.mkv',
  relativePath: 'Movie.1999.mkv',
  folderName: 'Movie.1999',
  size: 2000,
  movie: { id: 1, title: 'Movie', year: 1999, overview: 'long', images: [] },
  quality: { quality: { id: 7, name: 'Bluray-1080p' }, revision: { version: 1, real: 0 } },
  languages: [{ id: 1, name: 'English' }],
  rejections: [],
};

const sonarrCandidate = {
  id: 11,
  path: '/downloads/Show.S01E01/Show.S01E01.mkv',
  relativePath: 'Show.S01E01.mkv',
  folderName: 'Show.S01E01',
  size: 1000,
  series: { id: 1, title: 'Show', overview: 'long', images: [] },
  seasonNumber: 1,
  episodes: [{ id: 19, seasonNumber: 1, episodeNumber: 1, title: 'Pilot', overview: 'x' }],
  quality: { quality: { id: 4, name: 'HDTV-720p' }, revision: { version: 1, real: 0 } },
  languages: [{ id: 1, name: 'English' }],
  rejections: [],
};

const cases: Case[] = [
  {
    product: 'radarr',
    label: 'Radarr',
    fileTool: 'radarr_delete_movie_file',
    fileNoun: 'movie file',
    fileIdArg: 'movieFileId',
    filePath: 'moviefile',
    fileBody: { id: 9, movieId: 2, relativePath: 'a.mkv', path: '/m/a.mkv', size: 1 },
    parentTool: 'radarr_delete_movie',
    parentIdArg: 'movieId',
    parentPath: 'movie',
    exclusionNoun: 'import exclusion',
    parentQuery: { deleteFiles: 'false', addImportExclusion: 'false' },
    importTool: 'radarr_import_folder',
    importFolder: '/downloads/Movie.1999',
    scanName: 'DownloadedMoviesScan',
    filePrefix: 'Movie.1999',
    candidate: radarrCandidate,
    previewSummary: {
      quality: 'Bluray-1080p',
      movie: { id: 1, title: 'Movie', year: 1999 },
    },
  },
  {
    product: 'sonarr',
    label: 'Sonarr',
    fileTool: 'sonarr_delete_episode_file',
    fileNoun: 'episode file',
    fileIdArg: 'episodeFileId',
    filePath: 'episodefile',
    fileBody: {
      id: 9,
      seriesId: 2,
      seasonNumber: 1,
      relativePath: 'a.mkv',
      path: '/m/a.mkv',
      size: 1,
    },
    parentTool: 'sonarr_delete_series',
    parentIdArg: 'seriesId',
    parentPath: 'series',
    exclusionNoun: 'import list exclusion',
    parentQuery: { deleteFiles: 'false', addImportListExclusion: 'false' },
    importTool: 'sonarr_import_folder',
    importFolder: '/downloads/Show.S01E01',
    scanName: 'DownloadedEpisodesScan',
    filePrefix: 'Show.S01E01',
    candidate: sonarrCandidate,
    previewSummary: {
      quality: 'HDTV-720p',
      series: { id: 1, title: 'Show' },
      episodes: [{ id: 19, seasonNumber: 1, episodeNumber: 1, title: 'Pilot' }],
    },
  },
];

describe.each(cases)('$label destructive tools on the wire (defaults only)', (c) => {
  const base = apiBase(c.product);
  const queueTool = `${c.product}_delete_queue_item`;
  const blocklistTool = `${c.product}_delete_blocklist_item`;

  it(`${queueTool} keeps the download in the client and off the blocklist`, async () => {
    server.use(http.delete(`${base}/queue/4`, ok));
    await call(c.product, queueTool, { id: 4 });
    expect(wire).toEqual([
      {
        method: 'DELETE',
        path: '/api/v3/queue/4',
        query: { removeFromClient: 'false', blocklist: 'false' },
      },
    ]);
  });

  it(`${blocklistTool} deletes only that blocklist entry`, async () => {
    server.use(http.delete(`${base}/blocklist/5`, ok));
    await call(c.product, blocklistTool, { id: 5 });
    expect(wire).toEqual([{ method: 'DELETE', path: '/api/v3/blocklist/5', query: {} }]);
  });

  it(`${c.fileTool} without confirm only reads the file`, async () => {
    server.use(http.get(`${base}/${c.filePath}/9`, () => HttpResponse.json(c.fileBody)));
    await call(c.product, c.fileTool, { [c.fileIdArg]: 9 });
    expect(wire).toEqual([{ method: 'GET', path: `/api/v3/${c.filePath}/9`, query: {} }]);
  });

  it(`${c.fileTool} with confirm deletes only that ${c.fileNoun}`, async () => {
    server.use(http.delete(`${base}/${c.filePath}/9`, ok));
    await call(c.product, c.fileTool, { [c.fileIdArg]: 9, confirm: true });
    expect(wire).toEqual([{ method: 'DELETE', path: `/api/v3/${c.filePath}/9`, query: {} }]);
  });

  it(`${c.parentTool} keeps the files and adds no ${c.exclusionNoun}`, async () => {
    server.use(http.delete(`${base}/${c.parentPath}/3`, ok));
    await call(c.product, c.parentTool, { [c.parentIdArg]: 3 });
    expect(wire).toEqual([
      { method: 'DELETE', path: `/api/v3/${c.parentPath}/3`, query: c.parentQuery },
    ]);
  });
});

describe('sonarr_monitor_episodes on the wire', () => {
  it('sonarr_monitor_episodes sends the episode ids and state in the PUT body', async () => {
    const base = apiBase('sonarr');
    let body: unknown;
    server.use(
      http.put(`${base}/episode/monitor`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json([
          {
            id: 11,
            seriesId: 3,
            seasonNumber: 1,
            episodeNumber: 1,
            title: 'Pilot',
            monitored: false,
            hasFile: false,
          },
        ]);
      }),
    );
    const result = await call('sonarr', 'sonarr_monitor_episodes', {
      episodeIds: [11, 12],
      monitored: false,
    });
    expect(wire).toEqual([{ method: 'PUT', path: '/api/v3/episode/monitor', query: {} }]);
    expect(body).toEqual({ episodeIds: [11, 12], monitored: false });
    expect(result).toEqual([expect.objectContaining({ id: 11, monitored: false })]);
  });
});

describe.each(cases)('$importTool needs confirm in every importMode', (c) => {
  const base = apiBase(c.product);
  const tool = c.importTool;
  const folder = c.importFolder;
  let posts: unknown[] = [];
  beforeEach(() => {
    posts = [];
    server.use(
      http.get(`${base}/manualimport`, () => HttpResponse.json([c.candidate])),
      http.post(`${base}/command`, async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json({ id: 42, name: c.scanName, status: 'queued' });
      }),
    );
  });

  const preview = [
    { method: 'GET', path: '/api/v3/manualimport', query: { folder, filterExistingFiles: 'true' } },
  ];

  it.each([
    ['Move', { importMode: 'Move' }],
    ['Auto', { importMode: 'Auto' }],
    ['Copy', { importMode: 'Copy' }],
    ['omitted importMode', {}],
    ['confirm: false', { importMode: 'Copy', confirm: false }],
  ])('%s without confirm posts no command and previews the candidates', async (_label, args) => {
    const result = await call(c.product, tool, { path: folder, ...args });
    expect(wire).toEqual(preview);
    expect(posts).toEqual([]);
    expect(result).toEqual({
      total: 1,
      candidates: [
        expect.objectContaining({
          path: c.candidate.path,
          ...c.previewSummary,
          rejections: [],
        }),
      ],
      confirmRequired: true,
      note: expect.stringMatching(
        new RegExp(
          `confirm=true runs the scan.*Auto as Move.*source folder.*seeding.*Copy.*upgrade.*approximation.*${c.product}_manual_import`,
          's',
        ),
      ),
    });
  });

  it('confirm: true runs a Copy scan', async () => {
    await call(c.product, tool, { path: folder, importMode: 'Copy', confirm: true });
    expect(wire).toEqual([{ method: 'POST', path: '/api/v3/command', query: {} }]);
    expect(posts).toEqual([{ name: c.scanName, path: folder, importMode: 'Copy' }]);
  });

  it('a preview of more than 100 candidates lists 100 and the real total', async () => {
    const many = Array.from({ length: 101 }, (_, i) => ({
      ...c.candidate,
      id: i,
      path: `${folder}/${c.filePrefix}.${i}.mkv`,
    }));
    server.use(http.get(`${base}/manualimport`, () => HttpResponse.json(many)));
    const result = (await call(c.product, tool, { path: folder })) as {
      total: number;
      candidates: { path: string }[];
    };
    expect(posts).toEqual([]);
    expect(result.total).toBe(101);
    expect(result.candidates).toHaveLength(100);
    expect(result.candidates[99]?.path).toBe(`${folder}/${c.filePrefix}.99.mkv`);
  });

  it('a failing preview read is an error and posts no command', async () => {
    server.use(
      http.get(`${base}/manualimport`, () =>
        HttpResponse.json({ message: 'boom' }, { status: 500 }),
      ),
    );
    await expect(call(c.product, tool, { path: folder })).rejects.toThrow();
    expect(wire).toEqual(preview);
    expect(posts).toEqual([]);
  });

  it('confirm: true runs a Move scan', async () => {
    const result = await call(c.product, tool, {
      path: folder,
      importMode: 'Move',
      confirm: true,
    });
    expect(wire).toEqual([{ method: 'POST', path: '/api/v3/command', query: {} }]);
    expect(posts).toEqual([{ name: c.scanName, path: folder, importMode: 'Move' }]);
    expect(result).toMatchObject({ commandId: 42, status: 'queued' });
  });

  it("confirm given as the string 'true' runs nothing", async () => {
    expect(() =>
      call(c.product, tool, { path: folder, importMode: 'Move', confirm: 'true' }),
    ).toThrow();
    expect(wire).toEqual([]);
    // Past the schema too: only a literal true runs the scan.
    const result = await handlerOf(
      c.product,
      tool,
    )?.({
      path: folder,
      importMode: 'Move',
      confirm: 'true',
    } as never);
    expect(wire).toEqual(preview);
    expect(posts).toEqual([]);
    expect(result).toMatchObject({ confirmRequired: true });
  });
});
