import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createSonarrClient } from '../../src/sonarr/client.js';
import { createSonarrTools } from '../../src/sonarr/tools.js';

// The destructive tools wired to the real client, so the request that reaches the
// server is what is asserted, not what the tool hands to a mocked client.

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

interface WireRequest {
  method: string;
  path: string;
  query: Record<string, string>;
}

// Every request msw sees, handled or not, so an extra or misrouted call shows up too.
let wire: WireRequest[] = [];
beforeEach(() => {
  wire = [];
});
server.events.on('request:start', ({ request }) => {
  const target = new URL(request.url);
  wire.push({
    method: request.method,
    path: target.pathname,
    query: Object.fromEntries(target.searchParams),
  });
});

const base = 'http://sonarr.test:8989/api/v3';
const ok = () => new HttpResponse(null, { status: 200 });
const tools = createSonarrTools(
  createSonarrClient({ baseUrl: 'http://sonarr.test:8989', apiKey: 'k' }),
);

/** Calls a tool the way the MCP server does: arguments validated against its input schema first. */
function call(name: string, args: Record<string, unknown>) {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool named ${name}`);
  return tool.handler(z.object(tool.inputSchema).parse(args));
}

describe('Sonarr destructive tools on the wire (defaults only)', () => {
  it('sonarr_delete_queue_item keeps the download in the client and off the blocklist', async () => {
    server.use(http.delete(`${base}/queue/4`, ok));
    await call('sonarr_delete_queue_item', { id: 4 });
    expect(wire).toEqual([
      {
        method: 'DELETE',
        path: '/api/v3/queue/4',
        query: { removeFromClient: 'false', blocklist: 'false' },
      },
    ]);
  });

  it('sonarr_delete_blocklist_item deletes only that blocklist entry', async () => {
    server.use(http.delete(`${base}/blocklist/5`, ok));
    await call('sonarr_delete_blocklist_item', { id: 5 });
    expect(wire).toEqual([{ method: 'DELETE', path: '/api/v3/blocklist/5', query: {} }]);
  });

  it('sonarr_delete_episode_file without confirm only reads the file', async () => {
    server.use(
      http.get(`${base}/episodefile/9`, () =>
        HttpResponse.json({
          id: 9,
          seriesId: 2,
          seasonNumber: 1,
          relativePath: 'a.mkv',
          path: '/m/a.mkv',
          size: 1,
        }),
      ),
    );
    await call('sonarr_delete_episode_file', { episodeFileId: 9 });
    expect(wire).toEqual([{ method: 'GET', path: '/api/v3/episodefile/9', query: {} }]);
  });

  it('sonarr_delete_episode_file with confirm deletes only that episode file', async () => {
    server.use(http.delete(`${base}/episodefile/9`, ok));
    await call('sonarr_delete_episode_file', { episodeFileId: 9, confirm: true });
    expect(wire).toEqual([{ method: 'DELETE', path: '/api/v3/episodefile/9', query: {} }]);
  });

  it('sonarr_delete_series keeps the files and adds no import list exclusion', async () => {
    server.use(http.delete(`${base}/series/3`, ok));
    await call('sonarr_delete_series', { seriesId: 3 });
    expect(wire).toEqual([
      {
        method: 'DELETE',
        path: '/api/v3/series/3',
        query: { deleteFiles: 'false', addImportListExclusion: 'false' },
      },
    ]);
  });

  it('sonarr_monitor_episodes sends the episode ids and state in the PUT body', async () => {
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
    const result = await call('sonarr_monitor_episodes', {
      episodeIds: [11, 12],
      monitored: false,
    });
    expect(wire).toEqual([{ method: 'PUT', path: '/api/v3/episode/monitor', query: {} }]);
    expect(body).toEqual({ episodeIds: [11, 12], monitored: false });
    expect(result).toEqual([expect.objectContaining({ id: 11, monitored: false })]);
  });
});

describe('sonarr_import_folder needs confirm in every importMode', () => {
  const folder = '/downloads/Show.S01E01';
  const candidate = {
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
  let posts: unknown[] = [];
  beforeEach(() => {
    posts = [];
    server.use(
      http.get(`${base}/manualimport`, () => HttpResponse.json([candidate])),
      http.post(`${base}/command`, async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json({ id: 42, name: 'DownloadedEpisodesScan', status: 'queued' });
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
    const result = await call('sonarr_import_folder', { path: folder, ...args });
    expect(wire).toEqual(preview);
    expect(posts).toEqual([]);
    expect(result).toEqual({
      total: 1,
      candidates: [
        expect.objectContaining({
          path: candidate.path,
          quality: 'HDTV-720p',
          series: { id: 1, title: 'Show' },
          episodes: [{ id: 19, seasonNumber: 1, episodeNumber: 1, title: 'Pilot' }],
          rejections: [],
        }),
      ],
      confirmRequired: true,
      note: expect.stringMatching(
        /confirm=true runs the scan.*Auto as Move.*source folder.*seeding.*Copy.*upgrade.*approximation.*sonarr_manual_import/s,
      ),
    });
  });

  it('confirm: true runs a Copy scan', async () => {
    await call('sonarr_import_folder', { path: folder, importMode: 'Copy', confirm: true });
    expect(wire).toEqual([{ method: 'POST', path: '/api/v3/command', query: {} }]);
    expect(posts).toEqual([{ name: 'DownloadedEpisodesScan', path: folder, importMode: 'Copy' }]);
  });

  it('a preview of more than 100 candidates lists 100 and the real total', async () => {
    const many = Array.from({ length: 101 }, (_, i) => ({
      ...candidate,
      id: i,
      path: `${folder}/Show.S01E01.${i}.mkv`,
    }));
    server.use(http.get(`${base}/manualimport`, () => HttpResponse.json(many)));
    const result = (await call('sonarr_import_folder', { path: folder })) as {
      total: number;
      candidates: { path: string }[];
    };
    expect(posts).toEqual([]);
    expect(result.total).toBe(101);
    expect(result.candidates).toHaveLength(100);
    expect(result.candidates[99]?.path).toBe(`${folder}/Show.S01E01.99.mkv`);
  });

  it('a failing preview read is an error and posts no command', async () => {
    server.use(
      http.get(`${base}/manualimport`, () =>
        HttpResponse.json({ message: 'boom' }, { status: 500 }),
      ),
    );
    await expect(call('sonarr_import_folder', { path: folder })).rejects.toThrow();
    expect(wire).toEqual(preview);
    expect(posts).toEqual([]);
  });

  it('confirm: true runs a Move scan', async () => {
    const result = await call('sonarr_import_folder', {
      path: folder,
      importMode: 'Move',
      confirm: true,
    });
    expect(wire).toEqual([{ method: 'POST', path: '/api/v3/command', query: {} }]);
    expect(posts).toEqual([{ name: 'DownloadedEpisodesScan', path: folder, importMode: 'Move' }]);
    expect(result).toMatchObject({ commandId: 42, status: 'queued' });
  });

  it("confirm given as the string 'true' runs nothing", async () => {
    expect(() =>
      call('sonarr_import_folder', { path: folder, importMode: 'Move', confirm: 'true' }),
    ).toThrow();
    expect(wire).toEqual([]);
    const tool = tools.find((t) => t.name === 'sonarr_import_folder');
    // Past the schema too: only a literal true runs the scan.
    const result = await tool?.handler({
      path: folder,
      importMode: 'Move',
      confirm: 'true',
    } as never);
    expect(wire).toEqual(preview);
    expect(posts).toEqual([]);
    expect(result).toMatchObject({ confirmRequired: true });
  });
});
