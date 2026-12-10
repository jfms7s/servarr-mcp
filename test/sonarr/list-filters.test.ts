import { describe, expect, it, vi } from 'vitest';
import type { SonarrClient } from '../../src/sonarr/client.js';
import { createSonarrTools } from '../../src/sonarr/tools.js';

// Characterises sonarr_list_series filtering and the sonarr_search_releases mode validation.

function toolFor(name: string, overrides: Partial<SonarrClient>) {
  const tool = createSonarrTools(overrides as SonarrClient).find((t) => t.name === name);
  if (!tool) throw new Error(`no tool named ${name}`);
  return tool;
}

const row = (id: number, extra: Record<string, unknown>) => ({
  id,
  title: `Show ${id}`,
  year: 2020,
  status: 'continuing',
  monitored: true,
  qualityProfileId: 1,
  tvdbId: id,
  tags: [],
  seasons: [],
  ...extra,
});

const library = [
  row(1, { title: 'Andor', path: '/tv/Andor', rootFolderPath: '/tv', genres: ['Sci-Fi'] }),
  row(2, {
    title: 'Naruto',
    monitored: false,
    path: '/anime/Naruto',
    rootFolderPath: '/anime',
    genres: ['Action'],
    seriesType: 'anime',
  }),
  row(3, { title: 'Bleach', rootFolderPath: '/anime', seriesType: 'anime' }),
];

async function titles(filters: Record<string, unknown>) {
  const tool = toolFor('sonarr_list_series', { listSeries: vi.fn().mockResolvedValue(library) });
  const result = (await tool.handler(filters)) as { series: { title: string }[] };
  return result.series.map((s) => s.title);
}

describe('sonarr_list_series filters', () => {
  it('matches rootFolder against the series path, falling back to its root folder', async () => {
    expect(await titles({ rootFolder: '/anime' })).toEqual(['Naruto', 'Bleach']);
    expect(await titles({ rootFolder: '/tv' })).toEqual(['Andor']);
  });

  it('filters by monitored state, including false', async () => {
    expect(await titles({ monitored: false })).toEqual(['Naruto']);
    expect(await titles({ monitored: true })).toEqual(['Andor', 'Bleach']);
  });

  it('filters by title substring case-insensitively', async () => {
    expect(await titles({ titleContains: 'AR' })).toEqual(['Naruto']);
  });

  it('drops series without genres when a genre is given', async () => {
    expect(await titles({ genre: 'action' })).toEqual(['Naruto']);
  });

  it('combines every filter', async () => {
    expect(
      await titles({
        rootFolder: '/anime',
        monitored: false,
        genre: 'act',
        titleContains: 'naru',
        seriesType: 'anime',
      }),
    ).toEqual(['Naruto']);
    expect(await titles({ rootFolder: '/anime', monitored: true, seriesType: 'anime' })).toEqual([
      'Bleach',
    ]);
  });
});

describe('sonarr_search_releases mode validation', () => {
  const tool = toolFor('sonarr_search_releases', {
    searchReleases: vi.fn().mockResolvedValue([]),
  });

  it.each([
    [{}, 'Must provide either episodeId alone OR seriesId + seasonNumber together'],
    [
      { episodeId: 1, seriesId: 2 },
      'Cannot mix episodeId with seriesId/seasonNumber; use one mode only',
    ],
    [
      { episodeId: 1, seasonNumber: 2 },
      'Cannot mix episodeId with seriesId/seasonNumber; use one mode only',
    ],
    [{ seriesId: 2 }, 'seriesId and seasonNumber must be provided together'],
    [{ seasonNumber: 2 }, 'seriesId and seasonNumber must be provided together'],
  ])('rejects %j', async (args, message) => {
    await expect(tool.handler(args)).rejects.toThrow(message);
  });
});
