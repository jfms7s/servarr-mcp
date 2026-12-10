import { describe, expect, it } from 'vitest';
import {
  DUNE,
  ANDOR_TMDB,
  ANDOR_TVDB,
  movie,
  event,
  request,
  trace,
  stage,
  apiError,
  clientsFor,
  tvRequest,
} from './trace-fixtures.js';

describe('servarr_trace_title with products missing', () => {
  it('Overseerr not configured: a tmdbId trace still returns record, history and queue', async () => {
    const { radarr } = clientsFor({
      movies: [movie({ hasFile: true })],
      history: [event('downloadFolderImported', '2026-10-30T12:00:00Z')],
    });
    const result = await trace({ radarr }, { tmdbId: DUNE });
    expect(result.stages.map((s) => [s.stage, s.ok])).toEqual([
      ['request', null],
      ['record', true],
      ['history', true],
      ['queue', true],
      ['indexers', null],
    ]);
    expect(stage(result, 'request')?.detail).toBe('not configured');
    expect(result.firstBrokenLink).toBeNull();
  });

  it('Prowlarr not configured: no grab fails history, indexers not configured', async () => {
    const { radarr, overseerr } = clientsFor();
    const result = await trace({ radarr, overseerr }, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBe('history');
    expect(stage(result, 'indexers')).toEqual({
      stage: 'indexers',
      ok: null,
      detail: 'not configured',
    });
  });

  it('the arr for the media type not configured: those stages are skipped, not failed', async () => {
    const { sonarr, overseerr } = clientsFor();
    const result = await trace({ sonarr, overseerr }, { tmdbId: DUNE });
    expect(result.firstBrokenLink).toBeNull();
    expect(stage(result, 'record')).toEqual({
      stage: 'record',
      ok: null,
      detail: 'not configured: Radarr',
    });
  });

  it('rejects overseerrRequestId without Overseerr', async () => {
    const { radarr } = clientsFor();
    await expect(trace({ radarr }, { overseerrRequestId: 5 })).rejects.toThrow(
      /overseerrRequestId needs Overseerr/,
    );
  });
});

describe('servarr_trace_title input', () => {
  it('rejects no input and more than one input', async () => {
    const clients = clientsFor();
    await expect(trace(clients, {})).rejects.toThrow(/exactly one/);
    await expect(trace(clients, { tmdbId: DUNE, title: 'Dune' })).rejects.toThrow(/exactly one/);
  });

  it('a title with several matches returns the candidates and stops', async () => {
    const clients = clientsFor();
    clients.overseerr.search.mockResolvedValue({
      page: 1,
      totalPages: 1,
      totalResults: 3,
      results: [
        { id: DUNE, mediaType: 'movie', title: 'Dune', releaseDate: '2021-10-22' },
        { id: 841, mediaType: 'movie', title: 'Dune', releaseDate: '1984-12-14' },
        { id: 1, mediaType: 'person', name: 'Someone' },
        { id: 90228, mediaType: 'tv', name: 'Dune: Prophecy', firstAirDate: '2024-11-17' },
      ],
    });
    const result = await trace(clients, { title: 'Dune', mediaType: 'movie' });
    expect(result.firstBrokenLink).toBeNull();
    expect(result.candidates).toEqual([
      { mediaType: 'movie', tmdbId: DUNE, title: 'Dune', year: 2021 },
      { mediaType: 'movie', tmdbId: 841, title: 'Dune', year: 1984 },
    ]);
    expect(clients.radarr.listMovies).not.toHaveBeenCalled();
  });

  it('a title with one Overseerr match is traced by its tmdb id', async () => {
    const clients = clientsFor({ movies: [movie({ hasFile: true })] });
    clients.overseerr.search.mockResolvedValue({
      page: 1,
      totalPages: 1,
      totalResults: 1,
      results: [{ id: DUNE, mediaType: 'movie', title: 'Dune', releaseDate: '2021-10-22' }],
    });
    const result = await trace(clients, { title: 'Dune' });
    expect(clients.radarr.listMovies).toHaveBeenCalledWith({ tmdbId: DUNE });
    expect(result.mediaType).toBe('movie');
    expect(result.title).toBe('Dune (2021)');
  });

  it('a title without Overseerr goes through the arr lookup', async () => {
    const { radarr, sonarr } = clientsFor();
    sonarr.lookupSeries.mockResolvedValue([{ title: 'Andor', year: 2022, tvdbId: ANDOR_TVDB }]);
    const result = await trace({ radarr, sonarr }, { title: 'Andor' });
    expect(radarr.lookupMovie).toHaveBeenCalledWith('Andor');
    expect(sonarr.listSeries).toHaveBeenCalledWith({ tvdbId: ANDOR_TVDB });
    expect(result.mediaType).toBe('tv');
  });

  it('a tvdbId traces the series in Sonarr', async () => {
    const { sonarr } = clientsFor();
    const result = await trace({ sonarr }, { tvdbId: ANDOR_TVDB });
    expect(result.mediaType).toBe('tv');
    expect(stage(result, 'record')?.detail).toBe(
      'Sonarr id 7, monitored, 12/12 episode files, quality profile 4, root /tv',
    );
    expect(sonarr.getSeriesHistory).toHaveBeenCalledWith(7);
    expect(result.firstBrokenLink).toBeNull();
  });

  it('a TV tmdbId is mapped to a tvdbId through Overseerr', async () => {
    const { sonarr, overseerr } = clientsFor();
    const result = await trace({ sonarr, overseerr }, { tmdbId: ANDOR_TMDB, mediaType: 'tv' });
    expect(overseerr.getTv).toHaveBeenCalledWith(ANDOR_TMDB);
    expect(sonarr.listSeries).toHaveBeenCalledWith({ tvdbId: ANDOR_TVDB });
    expect(result.title).toBe('Andor (2022)');
  });

  it('an Overseerr request id is traced from the request', async () => {
    const clients = clientsFor({ movies: [movie({ hasFile: true })] });
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(clients.overseerr.getRequest).toHaveBeenCalledWith(5);
    expect(clients.radarr.listMovies).toHaveBeenCalledWith({ tmdbId: DUNE });
    expect(stage(result, 'request')?.detail).toBe(
      'request 5 by Ana approved 2026-10-31, media processing',
    );
  });
});

describe('servarr_trace_title title lookup without Overseerr', () => {
  it('lists nothing found by the arr lookup as an input failure', async () => {
    const { radarr, sonarr } = clientsFor();
    const result = await trace({ radarr, sonarr }, { title: 'Nope', mediaType: 'tv' });
    expect(result.mediaType).toBe('tv');
    expect(result.firstBrokenLink).toBe('input');
    expect(result.stages).toEqual([
      { stage: 'input', ok: false, detail: 'Radarr/Sonarr lookup found nothing for "Nope"' },
    ]);
    expect(radarr.lookupMovie).not.toHaveBeenCalled();
  });

  it('a movie lookup match is traced with its year in the title', async () => {
    const { radarr, sonarr } = clientsFor({ movies: [] });
    radarr.lookupMovie.mockResolvedValue([{ title: 'Dune', year: 2021, tmdbId: DUNE }]);
    const result = await trace({ radarr, sonarr }, { title: 'Dune', mediaType: 'movie' });
    expect(sonarr.lookupSeries).not.toHaveBeenCalled();
    expect(radarr.listMovies).toHaveBeenCalledWith({ tmdbId: DUNE });
    expect(result.title).toBe('Dune (2021)');
    expect(stage(result, 'record')?.detail).toBe('not in Radarr');
  });

  it('a match without a year keeps the bare title', async () => {
    const { radarr } = clientsFor({ movies: [] });
    radarr.lookupMovie.mockResolvedValue([{ title: 'Dune', year: 0, tmdbId: DUNE }]);
    const result = await trace({ radarr }, { title: 'Dune' });
    expect(result.title).toBe('Dune');
  });

  it('more than ten matches list ten candidates and say so', async () => {
    const { radarr } = clientsFor();
    radarr.lookupMovie.mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => ({ title: `Dune ${i}`, year: 2000 + i, tmdbId: i + 1 })),
    );
    const result = await trace({ radarr }, { title: 'Dune' });
    expect(result.stages).toEqual([
      {
        stage: 'input',
        ok: null,
        detail:
          '"Dune" matched 12 titles (first 10 listed): ' +
          'call again with the tmdbId or tvdbId of one candidate',
      },
    ]);
    expect(result.candidates).toHaveLength(10);
    expect(result.mediaType).toBeNull();
    expect(result.title).toBeUndefined();
  });

  it('a few matches do not mention a listing limit', async () => {
    const { radarr, sonarr } = clientsFor();
    radarr.lookupMovie.mockResolvedValue([{ title: 'Dune', year: 2021, tmdbId: DUNE }]);
    sonarr.lookupSeries.mockResolvedValue([{ title: 'Dune', year: 0, tvdbId: 5 }]);
    const result = await trace({ radarr, sonarr }, { title: 'Dune' });
    expect(stage(result, 'input')?.detail).toBe(
      '"Dune" matched 2 titles: call again with the tmdbId or tvdbId of one candidate',
    );
    expect(result.candidates).toEqual([
      { mediaType: 'movie', tmdbId: DUNE, title: 'Dune', year: 2021 },
      { mediaType: 'tv', tvdbId: 5, title: 'Dune', year: undefined },
    ]);
  });
});

describe('servarr_trace_title title search through Overseerr', () => {
  it('a single tv result without a date is traced by its tmdb id', async () => {
    const clients = clientsFor();
    clients.overseerr.search.mockResolvedValue({
      page: 1,
      totalPages: 1,
      totalResults: 1,
      results: [{ id: ANDOR_TMDB, mediaType: 'tv', name: 'Andor' }],
    });
    const result = await trace(clients, { title: 'Andor', mediaType: 'tv' });
    expect(result.mediaType).toBe('tv');
    expect(clients.overseerr.getTv).toHaveBeenCalledWith(ANDOR_TMDB);
    expect(clients.sonarr.listSeries).toHaveBeenCalledWith({ tvdbId: ANDOR_TVDB });
  });

  it('a nameless result is listed with an empty title', async () => {
    const clients = clientsFor();
    clients.overseerr.search.mockResolvedValue({
      page: 1,
      totalPages: 1,
      totalResults: 2,
      results: [
        { id: 1, mediaType: 'movie' },
        { id: 2, mediaType: 'movie', title: 'B' },
      ],
    });
    const result = await trace(clients, { title: 'x' });
    expect(result.candidates?.[0]).toEqual({
      mediaType: 'movie',
      tmdbId: 1,
      title: '',
      year: undefined,
    });
  });
});

describe('servarr_trace_title Overseerr request id', () => {
  const tvRequest = (overrides: Record<string, unknown> = {}) =>
    request(2, {
      type: 'tv',
      media: { id: 1, tmdbId: ANDOR_TMDB, status: 3 },
      ...overrides,
    });

  it('rethrows an Overseerr error other than not found', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockRejectedValue(apiError('Overseerr', 500));
    await expect(trace(clients, { overseerrRequestId: 5 })).rejects.toThrow(
      /Overseerr returned 500/,
    );
  });

  it('a tv request maps its TVDB id through Overseerr and names the series', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(tvRequest());
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(result.mediaType).toBe('tv');
    expect(clients.overseerr.getTv).toHaveBeenCalledWith(ANDOR_TMDB);
    expect(clients.sonarr.listSeries).toHaveBeenCalledWith({ tvdbId: ANDOR_TVDB });
    expect(result.title).toBe('Andor (2022)');
    expect(stage(result, 'request')?.detail).toBe(
      'request 5 by Ana approved 2026-10-31, media processing',
    );
  });

  it('a tv request that already carries its TVDB id does not ask Overseerr again', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(
      tvRequest({ media: { id: 1, tmdbId: ANDOR_TMDB, tvdbId: ANDOR_TVDB, status: 3 } }),
    );
    await trace(clients, { overseerrRequestId: 5 });
    expect(clients.overseerr.getTv).not.toHaveBeenCalled();
    expect(clients.sonarr.listSeries).toHaveBeenCalledWith({ tvdbId: ANDOR_TVDB });
  });

  it('a TVDB mapping that fails leaves the record stage to say it has no TVDB id', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(tvRequest());
    clients.overseerr.getTv.mockRejectedValue(apiError('Overseerr', 503));
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(stage(result, 'request')?.ok).toBe(true);
    expect(stage(result, 'record')).toEqual({
      stage: 'record',
      ok: false,
      detail:
        'no TVDB id to find the series by: pass tvdbId (Overseerr maps a TMDB id when configured)',
    });
    expect(clients.sonarr.listSeries).not.toHaveBeenCalled();
  });

  it('a TVDB mapping from externalIds is used when mediaInfo has none', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(tvRequest());
    clients.overseerr.getTv.mockResolvedValue({
      id: ANDOR_TMDB,
      name: 'Andor',
      mediaInfo: { id: 1, tmdbId: ANDOR_TMDB, status: 3, tvdbId: 4242 },
      externalIds: { tvdbId: ANDOR_TVDB },
    });
    await trace(clients, { overseerrRequestId: 5 });
    expect(clients.sonarr.listSeries).toHaveBeenCalledWith({ tvdbId: 4242 });
  });

  it('infers tv from the media type when the request has no type', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(
      tvRequest({
        type: undefined,
        media: { id: 1, tmdbId: ANDOR_TMDB, tvdbId: ANDOR_TVDB, mediaType: 'tv', status: 3 },
      }),
    );
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(result.mediaType).toBe('tv');
  });

  it('with no type anywhere, a TVDB id means tv', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(
      request(2, { type: undefined, media: { id: 1, tvdbId: ANDOR_TVDB, status: 3 } }),
    );
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(result.mediaType).toBe('tv');
  });

  it('with no type anywhere, the given mediaType wins over the TVDB guess', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(
      request(2, { type: undefined, media: { id: 1, tmdbId: DUNE, tvdbId: 9, status: 3 } }),
    );
    const result = await trace(clients, { overseerrRequestId: 5, mediaType: 'movie' });
    expect(result.mediaType).toBe('movie');
  });

  it('with no type anywhere and no TVDB id, it is a movie', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(
      request(2, { type: undefined, media: { id: 1, tmdbId: DUNE, status: 3 } }),
    );
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(result.mediaType).toBe('movie');
  });

  it('a request without media cannot be followed to a movie', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(request(2, { media: undefined }));
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(stage(result, 'record')).toEqual({
      stage: 'record',
      ok: false,
      detail: 'no TMDB id to find the movie by',
    });
    expect(result.firstBrokenLink).toBe('record');
    expect(clients.radarr.listMovies).not.toHaveBeenCalled();
  });
});

describe('servarr_trace_title request lookup by id', () => {
  it('a tvdbId with Overseerr configured leaves the request stage unchecked', async () => {
    const clients = clientsFor();
    const result = await trace(clients, { tvdbId: ANDOR_TVDB });
    expect(stage(result, 'request')).toEqual({
      stage: 'request',
      ok: null,
      detail: 'not checked: Overseerr finds requests by TMDB id; pass tmdbId with mediaType tv',
    });
    expect(clients.overseerr.getTv).not.toHaveBeenCalled();
  });

  it('rejects a tvdbId with mediaType movie', async () => {
    await expect(trace(clientsFor(), { tvdbId: ANDOR_TVDB, mediaType: 'movie' })).rejects.toThrow(
      'tvdbId is a series id: leave out mediaType or set it to tv',
    );
  });

  it('a movie Overseerr does not know reads as not found', async () => {
    const clients = clientsFor();
    clients.overseerr.getMovie.mockRejectedValue(apiError('Overseerr', 404));
    const result = await trace(clients, { tmdbId: DUNE });
    expect(stage(result, 'request')).toEqual({
      stage: 'request',
      ok: null,
      detail: `Overseerr has no movie with TMDB id ${DUNE}`,
    });
  });

  it('a show Overseerr does not know reads as not found', async () => {
    const clients = clientsFor();
    clients.overseerr.getTv.mockRejectedValue(apiError('Overseerr', 404));
    const result = await trace(clients, { tmdbId: ANDOR_TMDB, mediaType: 'tv' });
    expect(stage(result, 'request')).toEqual({
      stage: 'request',
      ok: null,
      detail: `Overseerr has no tv with TMDB id ${ANDOR_TMDB}`,
    });
    expect(clients.sonarr.listSeries).not.toHaveBeenCalled();
  });

  it('a show with requests is judged and named without a year when it has no air date', async () => {
    const clients = clientsFor();
    clients.overseerr.getTv.mockResolvedValue({
      id: ANDOR_TMDB,
      name: 'Andor',
      mediaInfo: {
        id: 1,
        tmdbId: ANDOR_TMDB,
        tvdbId: ANDOR_TVDB,
        status: 5,
        requests: [request(2, { type: 'tv' })],
      },
    });
    const result = await trace(clients, { tmdbId: ANDOR_TMDB, mediaType: 'tv' });
    expect(result.title).toBe('Andor');
    expect(stage(result, 'request')?.detail).toBe(
      'request 5 by Ana approved 2026-10-31, media available',
    );
  });

  it('a movie without a release date is named without a year', async () => {
    const clients = clientsFor({ movies: [] });
    clients.overseerr.getMovie.mockResolvedValue({ id: DUNE, title: 'Dune' });
    const result = await trace(clients, { tmdbId: DUNE });
    expect(result.title).toBe('Dune');
    expect(stage(result, 'request')?.detail).toBe(
      'no Overseerr request (added directly, or never requested)',
    );
    expect(stage(result, 'record')?.detail).toBe('not in Radarr');
  });
});

describe('servarr_trace_title shows without a TVDB id', () => {
  const noTvdb =
    'no TVDB id to find the series by: pass tvdbId (Overseerr maps a TMDB id when configured)';

  it('a tmdbId that Overseerr cannot map to a TVDB id fails the record stage', async () => {
    const clients = clientsFor();
    clients.overseerr.getTv.mockResolvedValue({ id: ANDOR_TMDB, name: 'Andor' });
    const result = await trace(clients, { tmdbId: ANDOR_TMDB, mediaType: 'tv' });
    expect(stage(result, 'record')?.detail).toBe(noTvdb);
  });

  it('a request whose show Overseerr cannot map to a TVDB id fails the record stage', async () => {
    const clients = clientsFor();
    clients.overseerr.getRequest.mockResolvedValue(tvRequest());
    clients.overseerr.getTv.mockResolvedValue({ id: ANDOR_TMDB, name: 'Andor' });
    const result = await trace(clients, { overseerrRequestId: 5 });
    expect(stage(result, 'record')?.detail).toBe(noTvdb);
  });
});
