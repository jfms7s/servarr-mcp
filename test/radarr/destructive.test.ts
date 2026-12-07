import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createRadarrClient } from '../../src/radarr/client.js';
import { createRadarrTools } from '../../src/radarr/tools.js';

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

const base = 'http://radarr.test:7878/api/v3';
const ok = () => new HttpResponse(null, { status: 200 });
const tools = createRadarrTools(
  createRadarrClient({ baseUrl: 'http://radarr.test:7878', apiKey: 'k' }),
);

/** Calls a tool the way the MCP server does: arguments validated against its input schema first. */
function call(name: string, args: Record<string, unknown>) {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool named ${name}`);
  return tool.handler(z.object(tool.inputSchema).parse(args));
}

describe('Radarr destructive tools on the wire (defaults only)', () => {
  it('radarr_delete_queue_item keeps the download in the client and off the blocklist', async () => {
    server.use(http.delete(`${base}/queue/4`, ok));
    await call('radarr_delete_queue_item', { id: 4 });
    expect(wire).toEqual([
      {
        method: 'DELETE',
        path: '/api/v3/queue/4',
        query: { removeFromClient: 'false', blocklist: 'false' },
      },
    ]);
  });

  it('radarr_delete_blocklist_item deletes only that blocklist entry', async () => {
    server.use(http.delete(`${base}/blocklist/5`, ok));
    await call('radarr_delete_blocklist_item', { id: 5 });
    expect(wire).toEqual([{ method: 'DELETE', path: '/api/v3/blocklist/5', query: {} }]);
  });

  it('radarr_delete_movie_file without confirm only reads the file', async () => {
    server.use(
      http.get(`${base}/moviefile/9`, () =>
        HttpResponse.json({ id: 9, movieId: 2, relativePath: 'a.mkv', path: '/m/a.mkv', size: 1 }),
      ),
    );
    await call('radarr_delete_movie_file', { movieFileId: 9 });
    expect(wire).toEqual([{ method: 'GET', path: '/api/v3/moviefile/9', query: {} }]);
  });

  it('radarr_delete_movie_file with confirm deletes only that movie file', async () => {
    server.use(http.delete(`${base}/moviefile/9`, ok));
    await call('radarr_delete_movie_file', { movieFileId: 9, confirm: true });
    expect(wire).toEqual([{ method: 'DELETE', path: '/api/v3/moviefile/9', query: {} }]);
  });

  it('radarr_delete_movie keeps the files and adds no import exclusion', async () => {
    server.use(http.delete(`${base}/movie/3`, ok));
    await call('radarr_delete_movie', { movieId: 3 });
    expect(wire).toEqual([
      {
        method: 'DELETE',
        path: '/api/v3/movie/3',
        query: { deleteFiles: 'false', addImportExclusion: 'false' },
      },
    ]);
  });
});

describe('radarr_import_folder needs confirm in every importMode', () => {
  const folder = '/downloads/Movie.1999';
  const candidate = {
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
  let posts: unknown[] = [];
  beforeEach(() => {
    posts = [];
    server.use(
      http.get(`${base}/manualimport`, () => HttpResponse.json([candidate])),
      http.post(`${base}/command`, async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json({ id: 42, name: 'DownloadedMoviesScan', status: 'queued' });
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
    const result = await call('radarr_import_folder', { path: folder, ...args });
    expect(wire).toEqual(preview);
    expect(posts).toEqual([]);
    expect(result).toEqual({
      total: 1,
      candidates: [
        expect.objectContaining({
          path: candidate.path,
          quality: 'Bluray-1080p',
          movie: { id: 1, title: 'Movie', year: 1999 },
          rejections: [],
        }),
      ],
      confirmRequired: true,
      note: expect.stringMatching(
        /confirm=true runs the scan.*Auto as Move.*source folder.*seeding.*Copy.*upgrade.*approximation.*radarr_manual_import/s,
      ),
    });
  });

  it('confirm: true runs a Copy scan', async () => {
    await call('radarr_import_folder', { path: folder, importMode: 'Copy', confirm: true });
    expect(wire).toEqual([{ method: 'POST', path: '/api/v3/command', query: {} }]);
    expect(posts).toEqual([{ name: 'DownloadedMoviesScan', path: folder, importMode: 'Copy' }]);
  });

  it('a preview of more than 100 candidates lists 100 and the real total', async () => {
    const many = Array.from({ length: 101 }, (_, i) => ({
      ...candidate,
      id: i,
      path: `${folder}/Movie.1999.${i}.mkv`,
    }));
    server.use(http.get(`${base}/manualimport`, () => HttpResponse.json(many)));
    const result = (await call('radarr_import_folder', { path: folder })) as {
      total: number;
      candidates: { path: string }[];
    };
    expect(posts).toEqual([]);
    expect(result.total).toBe(101);
    expect(result.candidates).toHaveLength(100);
    expect(result.candidates[99]?.path).toBe(`${folder}/Movie.1999.99.mkv`);
  });

  it('a failing preview read is an error and posts no command', async () => {
    server.use(
      http.get(`${base}/manualimport`, () =>
        HttpResponse.json({ message: 'boom' }, { status: 500 }),
      ),
    );
    await expect(call('radarr_import_folder', { path: folder })).rejects.toThrow();
    expect(wire).toEqual(preview);
    expect(posts).toEqual([]);
  });

  it('confirm: true runs a Move scan', async () => {
    const result = await call('radarr_import_folder', {
      path: folder,
      importMode: 'Move',
      confirm: true,
    });
    expect(wire).toEqual([{ method: 'POST', path: '/api/v3/command', query: {} }]);
    expect(posts).toEqual([{ name: 'DownloadedMoviesScan', path: folder, importMode: 'Move' }]);
    expect(result).toMatchObject({ commandId: 42, status: 'queued' });
  });

  it("confirm given as the string 'true' runs nothing", async () => {
    expect(() =>
      call('radarr_import_folder', { path: folder, importMode: 'Move', confirm: 'true' }),
    ).toThrow();
    expect(wire).toEqual([]);
    const tool = tools.find((t) => t.name === 'radarr_import_folder');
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
