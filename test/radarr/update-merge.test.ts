import { describe, expect, it, vi } from 'vitest';
import type { RadarrClient } from '../../src/radarr/client.js';
import { createRadarrTools } from '../../src/radarr/tools.js';
import { toolLookup } from '../helpers/tools.js';

const toolsFor = (overrides: Partial<RadarrClient>) =>
  toolLookup(createRadarrTools(overrides as RadarrClient));

const current = {
  id: 5,
  title: 'Dune',
  year: 2021,
  status: 'released',
  hasFile: true,
  tmdbId: 1,
  tags: [3],
  monitored: true,
  qualityProfileId: 4,
  minimumAvailability: 'inCinemas',
  rootFolderPath: '/movies',
  path: '/movies/Dune (2021)',
  folderName: '/movies/Dune (2021)',
};

function setup() {
  const getMovie = vi.fn().mockResolvedValue(current);
  const updateMovie = vi.fn().mockResolvedValue(current);
  return { updateMovie, update: toolsFor({ getMovie, updateMovie })('radarr_update_movie') };
}

describe('radarr_update_movie merge', () => {
  it('keeps every current field the caller did not pass', async () => {
    const { update, updateMovie } = setup();
    await update.handler({ movieId: 5 });
    const body = updateMovie.mock.calls[0]?.[1];
    expect(body).toEqual(current);
    expect(body).toHaveProperty('monitored', true);
    expect(body).toHaveProperty('qualityProfileId', 4);
    expect(body).toHaveProperty('minimumAvailability', 'inCinemas');
    expect(body).toHaveProperty('rootFolderPath', '/movies');
    expect(body).toHaveProperty('tags', [3]);
  });

  it('uses each field the caller passed, including false and an empty tag list', async () => {
    const { update, updateMovie } = setup();
    await update.handler({
      movieId: 5,
      monitored: false,
      qualityProfileId: 9,
      minimumAvailability: 'released',
      rootFolderPath: '/archive',
      moveFiles: false,
      tags: [],
    });
    expect(updateMovie.mock.calls[0]?.[1]).toMatchObject({
      monitored: false,
      qualityProfileId: 9,
      minimumAvailability: 'released',
      rootFolderPath: '/archive',
      tags: [],
    });
  });

  it.each([
    ['monitored', false],
    ['qualityProfileId', 9],
    ['minimumAvailability', 'announced'],
  ])('changes only %s when it is the only one passed', async (field, value) => {
    const { update, updateMovie } = setup();
    await update.handler({ movieId: 5, [field]: value });
    expect(updateMovie.mock.calls[0]?.[1]).toEqual({ ...current, [field]: value });
  });
});

describe('radarr_add_movie defaults', () => {
  it('monitors the movie and sets minimumAvailability released when they are not given', async () => {
    const addMovie = vi.fn().mockResolvedValue(current);
    await toolsFor({ addMovie })('radarr_add_movie').handler({
      title: 'Dune',
      tmdbId: 1,
      qualityProfileId: 4,
      rootFolderPath: '/movies',
    });
    expect(addMovie).toHaveBeenCalledWith(
      expect.objectContaining({
        monitored: true,
        minimumAvailability: 'released',
        addOptions: { searchForMovie: false },
      }),
    );
  });

  it('passes monitored: false and another minimumAvailability through', async () => {
    const addMovie = vi.fn().mockResolvedValue(current);
    await toolsFor({ addMovie })('radarr_add_movie').handler({
      title: 'Dune',
      tmdbId: 1,
      qualityProfileId: 4,
      rootFolderPath: '/movies',
      monitored: false,
      minimumAvailability: 'announced',
    });
    expect(addMovie).toHaveBeenCalledWith(
      expect.objectContaining({ monitored: false, minimumAvailability: 'announced' }),
    );
  });
});

describe('radarr_list_movies genre filter', () => {
  const movies = [
    { ...current, id: 1, title: 'Dune', genres: ['Sci-Fi'] },
    { ...current, id: 2, title: 'No Genres', genres: undefined },
    { ...current, id: 3, title: 'Heat', genres: ['Crime'], monitored: false },
  ];
  const titles = async (filters: Record<string, unknown>) => {
    const tool = toolsFor({ listMovies: vi.fn().mockResolvedValue(movies) })('radarr_list_movies');
    const result = (await tool.handler(filters)) as { movies: { title: string }[] };
    return result.movies.map((m) => m.title);
  };

  it('drops a movie with no genres instead of failing', async () => {
    expect(await titles({ genre: 'sci' })).toEqual(['Dune']);
  });

  it('filters by monitored state and title substring', async () => {
    expect(await titles({ monitored: false })).toEqual(['Heat']);
    expect(await titles({ titleContains: 'GEN' })).toEqual(['No Genres']);
  });
});
