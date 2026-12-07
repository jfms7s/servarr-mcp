import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { RadarrClient } from '../../src/radarr/client.js';
import { createRadarrTools } from '../../src/radarr/tools.js';

function toolsFor(overrides: Partial<RadarrClient>) {
  const tools = createRadarrTools(overrides as RadarrClient);
  return (name: string) => {
    const tool = tools.find((t) => t.name === name);
    if (!tool) throw new Error(`no tool named ${name}`);
    return tool;
  };
}

const movie = {
  id: 1,
  title: 'Dune',
  year: 2021,
  status: 'released',
  monitored: true,
  hasFile: false,
  qualityProfileId: 1,
  tmdbId: 438631,
  tags: [],
};

function roots(...paths: string[]) {
  return vi
    .fn()
    .mockResolvedValue(
      paths.map((path, i) => ({ id: i + 1, path, accessible: true, freeSpace: 0 })),
    );
}

describe('createRadarrTools', () => {
  it('registers all 29 tools with unique radarr_ prefixed names', () => {
    const names = createRadarrTools({} as RadarrClient).map((t) => t.name);
    expect(names).toHaveLength(29);
    expect(names.every((n) => n.startsWith('radarr_'))).toBe(true);
    expect(new Set(names).size).toBe(29);
  });

  it('summarises the movie list', async () => {
    const get = toolsFor({ listMovies: vi.fn().mockResolvedValue([movie]) });
    const result = (await get('radarr_list_movies').handler({})) as unknown as {
      totalMatched: number;
      movies: unknown[];
    };
    expect(result.totalMatched).toBe(1);
    expect(result.movies).toEqual([expect.objectContaining({ id: 1, title: 'Dune' })]);
  });

  it('summarises get_movie by default and returns the raw record with full=true', async () => {
    const raw = {
      ...movie,
      id: 4,
      title: 'Arrival',
      hasFile: true,
      rootFolderPath: '/movies',
      added: '2020-01-01T00:00:00Z',
      minimumAvailability: 'released',
      images: [{ coverType: 'poster', url: '/poster.jpg' }],
      alternateTitles: [{ title: 'Story of Your Life' }],
      ratings: { imdb: { value: 7.9, votes: 1 } },
      movieFile: {
        id: 9,
        movieId: 4,
        relativePath: 'Arrival.mkv',
        path: '/movies/Arrival/Arrival.mkv',
        size: 456,
        dateAdded: '2020-01-02T00:00:00Z',
        quality: { quality: { id: 7, name: 'Bluray-1080p' } },
        mediaInfo: { videoCodec: 'x264' },
      },
    };
    const getMovie = vi.fn().mockResolvedValue(raw);
    const get = toolsFor({ getMovie });

    const summary = (await get('radarr_get_movie').handler({ movieId: 4 })) as Record<
      string,
      unknown
    >;
    expect(getMovie).toHaveBeenCalledWith(4);
    expect(summary).not.toHaveProperty('images');
    expect(summary).not.toHaveProperty('alternateTitles');
    expect(summary).not.toHaveProperty('ratings');
    expect(JSON.stringify(summary)).not.toContain('mediaInfo');
    expect(summary).toMatchObject({
      id: 4,
      rootFolderPath: '/movies',
      minimumAvailability: 'released',
      movieFile: { id: 9, relativePath: 'Arrival.mkv', size: 456, quality: 'Bluray-1080p' },
    });

    const full = (await get('radarr_get_movie').handler({ movieId: 4, full: true })) as Record<
      string,
      unknown
    >;
    expect(full).toBe(raw);
    expect(full).toHaveProperty('images');
    expect(full).toHaveProperty('alternateTitles');
  });

  it('lists quality profiles, shaped root folders and tags in one call', async () => {
    const get = toolsFor({
      listQualityProfiles: vi
        .fn()
        .mockResolvedValue([
          { id: 4, name: 'HD-1080p', upgradeAllowed: true, cutoff: 9, items: [{}, {}] },
        ]),
      listRootFolders: vi.fn().mockResolvedValue([
        {
          id: 1,
          path: '/movies',
          accessible: true,
          freeSpace: 5,
          unmappedFolders: [{ name: 'a' }, { name: 'b' }, { name: 'c' }],
        },
      ]),
      listTags: vi.fn().mockResolvedValue([{ id: 2, label: 'kids' }]),
    });
    const result = (await get('radarr_list_options').handler({})) as {
      rootFolders: Array<Record<string, unknown>>;
    };
    expect(result).toEqual({
      qualityProfiles: [{ id: 4, name: 'HD-1080p', upgradeAllowed: true, cutoff: 9 }],
      rootFolders: [
        { id: 1, path: '/movies', accessible: true, freeSpace: 5, unmappedFolderCount: 3 },
      ],
      tags: [{ id: 2, label: 'kids' }],
    });
    expect(result.rootFolders[0]).not.toHaveProperty('unmappedFolders');
  });

  it('maps searchForMovie into addOptions', async () => {
    const addMovie = vi.fn().mockResolvedValue(movie);
    const get = toolsFor({ addMovie });
    await get('radarr_add_movie').handler({
      title: 'Dune',
      tmdbId: 438631,
      qualityProfileId: 1,
      rootFolderPath: '/movies',
      searchForMovie: true,
    });
    expect(addMovie).toHaveBeenCalledWith(
      expect.objectContaining({ addOptions: { searchForMovie: true } }),
    );
  });

  it('defaults delete_movie to keeping files', async () => {
    const deleteMovie = vi.fn().mockResolvedValue(undefined);
    const get = toolsFor({ deleteMovie });
    await get('radarr_delete_movie').handler({ movieId: 2 });
    expect(deleteMovie).toHaveBeenCalledWith(2, { deleteFiles: false, addImportExclusion: false });
  });

  it('defaults delete_queue_item to safe removal', async () => {
    const deleteQueueItem = vi.fn().mockResolvedValue(undefined);
    const get = toolsFor({ deleteQueueItem });
    await get('radarr_delete_queue_item').handler({ id: 4 });
    expect(deleteQueueItem).toHaveBeenCalledWith(4, { removeFromClient: false, blocklist: false });
  });

  it('restricts run_command to supported command names including RenameMovie', () => {
    const tool = createRadarrTools({} as RadarrClient).find((t) => t.name === 'radarr_run_command');
    if (!tool) throw new Error('radarr_run_command is not registered');
    const schema = z.object(tool.inputSchema).pick({ name: true });
    expect(() => schema.parse({ name: 'MoviesSearch' })).not.toThrow();
    expect(() => schema.parse({ name: 'RenameMovie' })).not.toThrow();
    expect(() => schema.parse({ name: 'MoveMovie' })).toThrow();
    expect(() => schema.parse({ name: 'Nope' })).toThrow();
  });

  it('propagates client errors', async () => {
    const get = toolsFor({ listMovies: vi.fn().mockRejectedValue(new Error('down')) });
    await expect(get('radarr_list_movies').handler({})).rejects.toThrow('down');
  });

  it('update_movie merges changes with fetched record and preserves other fields', async () => {
    const getMovie = vi.fn().mockResolvedValue({
      id: 5,
      title: 'Dune',
      monitored: true,
      qualityProfileId: 1,
      minimumAvailability: 'released',
      tags: [1, 2],
      year: 2021,
      status: 'released',
    });
    const updateMovie = vi.fn().mockResolvedValue({
      id: 5,
      title: 'Dune',
      monitored: false,
      qualityProfileId: 1,
      minimumAvailability: 'released',
      tags: [1, 2],
      year: 2021,
      status: 'released',
    });
    const get = toolsFor({ getMovie, updateMovie });
    await get('radarr_update_movie').handler({ movieId: 5, monitored: false });
    expect(updateMovie).toHaveBeenCalledWith(
      5,
      expect.objectContaining({
        id: 5,
        title: 'Dune',
        monitored: false,
        qualityProfileId: 1,
        minimumAvailability: 'released',
        tags: [1, 2],
      }),
      { moveFiles: false },
    );
  });

  it('update_movie calculates new path when rootFolderPath is provided, preserving folder name', async () => {
    const getMovie = vi.fn().mockResolvedValue({
      id: 5,
      title: 'Chicken Run',
      year: 2000,
      path: '/mnt/archive/media/movies/Chicken Run (2000)',
      monitored: true,
      qualityProfileId: 1,
      minimumAvailability: 'released',
      tags: [],
      status: 'released',
      tmdbId: 1,
      hasFile: true,
    });
    const updateMovie = vi.fn().mockResolvedValue({
      id: 5,
      title: 'Chicken Run',
      year: 2000,
      path: '/mnt/archive/media/movies-animation/Chicken Run (2000)',
      rootFolderPath: '/mnt/archive/media/movies-animation',
      monitored: true,
      qualityProfileId: 1,
      minimumAvailability: 'released',
      tags: [],
      status: 'released',
      tmdbId: 1,
      hasFile: true,
    });
    const get = toolsFor({ getMovie, updateMovie });
    await get('radarr_update_movie').handler({
      movieId: 5,
      rootFolderPath: '/mnt/archive/media/movies-animation',
      moveFiles: true,
    });
    expect(updateMovie).toHaveBeenCalledWith(
      5,
      expect.objectContaining({
        rootFolderPath: '/mnt/archive/media/movies-animation',
        path: '/mnt/archive/media/movies-animation/Chicken Run (2000)',
      }),
      { moveFiles: true },
    );
  });

  it('update_movie handles rootFolderPath with trailing slashes correctly', async () => {
    const movieData = {
      id: 5,
      title: 'Movie',
      year: 2020,
      path: '/old/Movie (2020)',
      monitored: true,
      qualityProfileId: 1,
      minimumAvailability: 'released',
      tags: [],
      status: 'released',
      tmdbId: 1,
      hasFile: true,
    };
    const getMovie = vi.fn().mockResolvedValue(movieData);
    const updateMovie = vi.fn().mockResolvedValue(movieData);
    const get = toolsFor({ getMovie, updateMovie });
    await get('radarr_update_movie').handler({
      movieId: 5,
      rootFolderPath: '/new/root/',
      moveFiles: false,
    });
    // Should normalize the trailing slash to avoid double slashes
    expect(updateMovie).toHaveBeenCalledWith(
      5,
      expect.objectContaining({
        path: '/new/root/Movie (2020)',
      }),
      { moveFiles: false },
    );
  });

  it('update_movie preserves path when rootFolderPath is not provided', async () => {
    const movieData = {
      id: 5,
      title: 'Movie',
      year: 2020,
      path: '/movies/Movie (2020)',
      monitored: true,
      qualityProfileId: 1,
      minimumAvailability: 'released',
      tags: [],
      status: 'released',
      tmdbId: 1,
      hasFile: true,
    };
    const getMovie = vi.fn().mockResolvedValue(movieData);
    const updateMovie = vi.fn().mockResolvedValue(movieData);
    const get = toolsFor({ getMovie, updateMovie });
    await get('radarr_update_movie').handler({
      movieId: 5,
      monitored: false,
    });
    // Path should remain unchanged when rootFolderPath is not provided
    expect(updateMovie).toHaveBeenCalledWith(
      5,
      expect.objectContaining({
        path: '/movies/Movie (2020)',
        monitored: false,
      }),
      { moveFiles: false },
    );
  });

  it('search_releases assigns rank to full unfiltered list, then filters', async () => {
    const searchReleases = vi.fn().mockResolvedValue([
      {
        guid: 'abc-123',
        title: 'Dune.2021.1080p.BluRay',
        indexerId: 1,
        indexer: 'Indexer1',
        size: 5368709120,
        age: 14,
        protocol: 'torrent',
        approved: true,
      },
      {
        guid: 'def-456',
        title: 'Dune.2021.720p.BluRay',
        indexerId: 2,
        indexer: 'Indexer2',
        size: 2684354560,
        age: 10,
        protocol: 'torrent',
        approved: false,
      },
      {
        guid: 'ghi-789',
        title: 'Dune.2021.1080p.WEB-DL',
        indexerId: 1,
        indexer: 'Indexer1',
        size: 4294967296,
        age: 5,
        protocol: 'torrent',
        approved: true,
      },
    ]);
    const get = toolsFor({ searchReleases });

    interface SearchResult {
      total: number;
      matched: number;
      returned: number;
      releases: Array<{ rank: number }>;
    }

    // No filters
    const result1 = (await get('radarr_search_releases').handler({
      movieId: 12,
    })) as SearchResult;
    expect(result1.total).toBe(3);
    expect(result1.matched).toBe(3);
    expect(result1.returned).toBe(3);
    expect(result1.releases).toHaveLength(3);
    expect(result1.releases[0]?.rank).toBe(1);
    expect(result1.releases[1]?.rank).toBe(2);
    expect(result1.releases[2]?.rank).toBe(3);

    // With titleContains filter (case-insensitive)
    const result2 = (await get('radarr_search_releases').handler({
      movieId: 12,
      titleContains: '1080p',
    })) as SearchResult;
    expect(result2.total).toBe(3);
    expect(result2.matched).toBe(2);
    expect(result2.returned).toBe(2);
    expect(result2.releases[0]?.rank).toBe(1);
    expect(result2.releases[1]?.rank).toBe(3);

    // With approvedOnly filter
    const result3 = (await get('radarr_search_releases').handler({
      movieId: 12,
      approvedOnly: true,
    })) as SearchResult;
    expect(result3.total).toBe(3);
    expect(result3.matched).toBe(2);
    expect(result3.returned).toBe(2);

    // With limit
    const result4 = (await get('radarr_search_releases').handler({
      movieId: 12,
      limit: 2,
    })) as SearchResult;
    expect(result4.total).toBe(3);
    expect(result4.matched).toBe(3);
    expect(result4.returned).toBe(2);
  });

  it('search_releases defaults titleContains to case-insensitive and limit to 20', async () => {
    const searchReleases = vi.fn().mockResolvedValue([
      {
        guid: 'test',
        title: 'DUNE.2021.1080P',
        indexerId: 1,
        indexer: 'Indexer',
        size: 5368709120,
        age: 1,
        protocol: 'torrent',
        approved: true,
      },
    ]);
    const get = toolsFor({ searchReleases });

    // titleContains is case-insensitive
    const result = (await get('radarr_search_releases').handler({
      movieId: 12,
      titleContains: 'dune',
    })) as unknown as { returned: number };
    expect(result.returned).toBe(1);

    // Default limit is 20
    const resultNoLimit = (await get('radarr_search_releases').handler({
      movieId: 12,
    })) as unknown as { returned: number };
    expect(resultNoLimit.returned).toBe(1);
  });

  it('grab_release sends only guid and indexerId', async () => {
    const grabRelease = vi.fn().mockResolvedValue({
      guid: 'abc-123',
      title: 'Dune.2021.1080p',
      indexerId: 1,
      indexer: 'Indexer',
      size: 5368709120,
      age: 14,
      protocol: 'torrent',
      approved: true,
    });
    const get = toolsFor({ grabRelease });
    const result = (await get('radarr_grab_release').handler({
      guid: 'abc-123',
      indexerId: 1,
    })) as unknown as { grabbed: boolean };
    expect(grabRelease).toHaveBeenCalledWith({ guid: 'abc-123', indexerId: 1 });
    expect(result.grabbed).toBe(true);
  });

  it('list_movies filters by rootFolder, hasFile, monitored, genre, and titleContains', async () => {
    const listMovies = vi.fn().mockResolvedValue([
      {
        id: 1,
        title: 'Dune',
        year: 2021,
        status: 'released',
        monitored: true,
        hasFile: true,
        qualityProfileId: 1,
        tmdbId: 438631,
        tags: [],
        path: '/movies/scifi/Dune',
        genres: ['sci-fi', 'action'],
      },
      {
        id: 2,
        title: 'Arrival',
        year: 2016,
        status: 'released',
        monitored: false,
        hasFile: false,
        qualityProfileId: 1,
        tmdbId: 329865,
        tags: [],
        path: '/archive/Arrival',
        genres: ['sci-fi', 'drama'],
      },
      {
        id: 3,
        title: 'The Matrix',
        year: 1999,
        status: 'released',
        monitored: true,
        hasFile: true,
        qualityProfileId: 1,
        tmdbId: 603,
        tags: [],
        path: '/movies/scifi/The Matrix',
        genres: ['sci-fi', 'action'],
      },
    ]);
    const get = toolsFor({ listMovies });

    // No filters
    const result1 = (await get('radarr_list_movies').handler({})) as unknown as {
      totalMatched: number;
      movies: unknown[];
    };
    expect(result1.totalMatched).toBe(3);
    expect(result1.movies).toHaveLength(3);

    // Filter by rootFolder
    const result2 = (await get('radarr_list_movies').handler({
      rootFolder: '/movies',
    })) as unknown as { totalMatched: number; movies: unknown[] };
    expect(result2.totalMatched).toBe(2);

    // Filter by hasFile
    const result3 = (await get('radarr_list_movies').handler({
      hasFile: true,
    })) as unknown as { totalMatched: number; movies: unknown[] };
    expect(result3.totalMatched).toBe(2);

    // Filter by monitored
    const result4 = (await get('radarr_list_movies').handler({
      monitored: true,
    })) as unknown as { totalMatched: number; movies: unknown[] };
    expect(result4.totalMatched).toBe(2);

    // Filter by genre (case-insensitive)
    const result5 = (await get('radarr_list_movies').handler({
      genre: 'drama',
    })) as unknown as { totalMatched: number; movies: unknown[] };
    expect(result5.totalMatched).toBe(1);

    // Filter by titleContains
    const result6 = (await get('radarr_list_movies').handler({
      titleContains: 'dune',
    })) as unknown as { totalMatched: number; movies: unknown[] };
    expect(result6.totalMatched).toBe(1);

    // Combined filters
    const result7 = (await get('radarr_list_movies').handler({
      genre: 'sci-fi',
      hasFile: true,
    })) as unknown as { totalMatched: number; movies: unknown[] };
    expect(result7.totalMatched).toBe(2);
  });

  it('list_movies applies offset and limit', async () => {
    const movies = Array.from({ length: 10 }, (_, i) => ({
      id: i + 1,
      title: `Movie ${i + 1}`,
      year: 2020 + i,
      status: 'released',
      monitored: true,
      hasFile: true,
      qualityProfileId: 1,
      tmdbId: 1000 + i,
      tags: [],
    }));
    const listMovies = vi.fn().mockResolvedValue(movies);
    const get = toolsFor({ listMovies });

    const result = (await get('radarr_list_movies').handler({
      offset: 2,
      limit: 3,
    })) as unknown as { totalMatched: number; offset: number; limit: number; movies: unknown[] };
    expect(result.totalMatched).toBe(10);
    expect(result.offset).toBe(2);
    expect(result.limit).toBe(3);
    expect(result.movies).toHaveLength(3);
  });

  it('update_movie includes rootFolderPath and passes moveFiles as option', async () => {
    const getMovie = vi.fn().mockResolvedValue({
      id: 5,
      title: 'Dune',
      path: '/old/movies/Dune (2021)',
      monitored: true,
      qualityProfileId: 1,
      minimumAvailability: 'released',
      tags: [],
      year: 2021,
      status: 'released',
      rootFolderPath: '/old/movies',
      tmdbId: 1,
      hasFile: true,
    });
    const updateMovie = vi.fn().mockResolvedValue({
      id: 5,
      title: 'Dune',
      path: '/new/movies/Dune (2021)',
      monitored: true,
      qualityProfileId: 1,
      minimumAvailability: 'released',
      tags: [],
      year: 2021,
      status: 'released',
      rootFolderPath: '/new/movies',
      tmdbId: 1,
      hasFile: true,
    });
    const get = toolsFor({ getMovie, updateMovie });
    await get('radarr_update_movie').handler({
      movieId: 5,
      rootFolderPath: '/new/movies',
      moveFiles: true,
    });
    expect(updateMovie).toHaveBeenCalledWith(
      5,
      expect.objectContaining({
        rootFolderPath: '/new/movies',
        path: '/new/movies/Dune (2021)',
      }),
      { moveFiles: true },
    );
  });

  it('list_movies rootFolder matches whole path segments, not sibling roots that share a prefix', async () => {
    const at = (id: number, path: string) => ({ ...movie, id, title: `Movie ${id}`, path });
    const listMovies = vi
      .fn()
      .mockResolvedValue([
        at(1, '/mnt/media/movies/Dune (2021)'),
        at(2, '/mnt/media/movies-animation/Up (2009)'),
        at(3, '/mnt/media/movies-anime/Akira (1988)'),
      ]);
    const get = toolsFor({ listMovies });

    const result = (await get('radarr_list_movies').handler({
      rootFolder: '/mnt/media/movies',
    })) as unknown as { totalMatched: number; movies: { id: number }[] };

    expect(result.totalMatched).toBe(1);
    expect(result.movies.map((m) => m.id)).toEqual([1]);
  });

  it('bulk_edit_movies rejects a file-moving batch above the limit without calling Radarr', async () => {
    const bulkEditMovies = vi.fn();
    const get = toolsFor({ bulkEditMovies });

    await expect(
      get('radarr_bulk_edit_movies').handler({
        movieIds: Array.from({ length: 11 }, (_, i) => i + 1),
        rootFolderPath: '/mnt/media/movies-animation',
        moveFiles: true,
      }),
    ).rejects.toThrow(/radarr_bulk_edit_movies.*10/);
    expect(bulkEditMovies).not.toHaveBeenCalled();
  });

  it('bulk_edit_movies does not limit batches that only change metadata', async () => {
    const bulkEditMovies = vi.fn().mockResolvedValue([]);
    const get = toolsFor({ bulkEditMovies });

    await get('radarr_bulk_edit_movies').handler({
      movieIds: Array.from({ length: 50 }, (_, i) => i + 1),
      monitored: false,
    });
    expect(bulkEditMovies).toHaveBeenCalledOnce();
  });

  it('bulk_edit_movies omits undefined fields in payload', async () => {
    const bulkEditMovies = vi.fn().mockResolvedValue([
      { id: 1, title: 'Movie 1', monitored: false },
      { id: 2, title: 'Movie 2', monitored: false },
    ]);
    const get = toolsFor({ bulkEditMovies });
    await get('radarr_bulk_edit_movies').handler({
      movieIds: [1, 2],
      monitored: false,
    });
    expect(bulkEditMovies).toHaveBeenCalledWith(
      expect.objectContaining({
        movieIds: [1, 2],
        monitored: false,
      }),
    );
    // Verify undefined fields are not in the payload
    const call = bulkEditMovies.mock.calls[0]![0];
    expect(call).not.toHaveProperty('tags');
    expect(call).not.toHaveProperty('rootFolderPath');
  });

  it('delete_movie returns preview when deleteFiles=true without confirmDeleteFiles', async () => {
    const getMovie = vi.fn().mockResolvedValue({
      id: 7,
      title: 'Dune',
      year: 2021,
      path: '/movies/Dune',
      monitored: true,
      hasFile: true,
      qualityProfileId: 1,
      tmdbId: 438631,
      tags: [],
    });
    const listMovieFiles = vi.fn().mockResolvedValue([
      { id: 1, relativePath: 'Dune.2021.1080p.mkv' },
      { id: 2, relativePath: 'Dune.2021.subs.srt' },
    ]);
    const get = toolsFor({ getMovie, listMovieFiles });
    const result = (await get('radarr_delete_movie').handler({
      movieId: 7,
      deleteFiles: true,
    })) as unknown as { wouldDelete: { files: unknown[] }; confirmRequired: boolean };
    expect(result.confirmRequired).toBe(true);
    expect(result.wouldDelete.files).toEqual(['Dune.2021.1080p.mkv', 'Dune.2021.subs.srt']);
  });

  it('delete_movie executes when confirmDeleteFiles=true', async () => {
    const deleteMovie = vi.fn().mockResolvedValue(undefined);
    const get = toolsFor({ deleteMovie });
    await get('radarr_delete_movie').handler({
      movieId: 7,
      deleteFiles: true,
      confirmDeleteFiles: true,
    });
    expect(deleteMovie).toHaveBeenCalledWith(7, { deleteFiles: true, addImportExclusion: false });
  });

  it('update_movie handles Windows-style paths correctly', async () => {
    const getMovie = vi.fn().mockResolvedValue({
      id: 5,
      title: 'Dune',
      year: 2021,
      path: 'D:\\Movies\\Dune (2021)',
      monitored: true,
      qualityProfileId: 1,
      minimumAvailability: 'released',
      tags: [],
      status: 'released',
      tmdbId: 1,
      hasFile: true,
      rootFolderPath: 'D:\\Movies',
    });
    const updateMovie = vi.fn().mockResolvedValue({
      id: 5,
      title: 'Dune',
      year: 2021,
      path: 'E:\\Movies2\\Dune (2021)',
      rootFolderPath: 'E:\\Movies2',
      monitored: true,
      qualityProfileId: 1,
      minimumAvailability: 'released',
      tags: [],
      status: 'released',
      tmdbId: 1,
      hasFile: true,
    });
    const get = toolsFor({ getMovie, updateMovie });
    await get('radarr_update_movie').handler({
      movieId: 5,
      rootFolderPath: 'E:\\Movies2',
      moveFiles: false,
    });
    expect(updateMovie).toHaveBeenCalledWith(
      5,
      expect.objectContaining({
        path: 'E:\\Movies2\\Dune (2021)',
      }),
      { moveFiles: false },
    );
  });

  it('update_movie preserves forward slashes when moving to Unix path', async () => {
    const getMovie = vi.fn().mockResolvedValue({
      id: 5,
      title: 'Dune',
      year: 2021,
      path: '/old/movies/Dune (2021)',
      monitored: true,
      qualityProfileId: 1,
      minimumAvailability: 'released',
      tags: [],
      status: 'released',
      tmdbId: 1,
      hasFile: true,
      rootFolderPath: '/old/movies',
    });
    const updateMovie = vi.fn().mockResolvedValue({
      id: 5,
      title: 'Dune',
      year: 2021,
      path: '/new/movies/Dune (2021)',
      rootFolderPath: '/new/movies',
      monitored: true,
      qualityProfileId: 1,
      minimumAvailability: 'released',
      tags: [],
      status: 'released',
      tmdbId: 1,
      hasFile: true,
    });
    const get = toolsFor({ getMovie, updateMovie });
    await get('radarr_update_movie').handler({
      movieId: 5,
      rootFolderPath: '/new/movies',
      moveFiles: false,
    });
    expect(updateMovie).toHaveBeenCalledWith(
      5,
      expect.objectContaining({
        path: '/new/movies/Dune (2021)',
      }),
      { moveFiles: false },
    );
  });

  it('get_rename_preview returns { total, shown, previews } envelope', async () => {
    const renamePreview = vi.fn().mockResolvedValue([
      {
        id: 1,
        movieId: 1,
        movieFileId: 1,
        existingPath: '/old/file1.mkv',
        newPath: '/new/file1.mkv',
      },
      {
        id: 2,
        movieId: 1,
        movieFileId: 2,
        existingPath: '/old/file2.mkv',
        newPath: '/new/file2.mkv',
      },
    ]);
    const get = toolsFor({ renamePreview });
    const result = (await get('radarr_get_rename_preview').handler({ movieIds: [1] })) as {
      total: number;
      shown: number;
      previews: unknown[];
    };
    expect(result.total).toBe(2);
    expect(result.shown).toBe(2);
    expect(result.previews).toHaveLength(2);
  });

  it('get_rename_preview caps at 100 but reports total', async () => {
    const previews = Array.from({ length: 150 }, (_, i) => ({
      id: i,
      movieId: 1,
      movieFileId: i,
      existingPath: `/old/file${i}.mkv`,
      newPath: `/new/file${i}.mkv`,
    }));
    const renamePreview = vi.fn().mockResolvedValue(previews);
    const get = toolsFor({ renamePreview });
    const result = (await get('radarr_get_rename_preview').handler({ movieIds: [1] })) as {
      total: number;
      shown: number;
      previews: unknown[];
    };
    expect(result.total).toBe(150);
    expect(result.shown).toBe(100);
    expect(result.previews).toHaveLength(100);
  });

  it('find_duplicate_movies detects exact duplicates by tmdbId', async () => {
    const listMovies = vi.fn().mockResolvedValue([
      {
        id: 1,
        title: 'Dune',
        year: 2021,
        tmdbId: 438631,
        path: '/movies/Dune',
        rootFolderPath: '/movies',
        status: 'released',
        monitored: true,
        qualityProfileId: 1,
        tags: [],
        hasFile: true,
      },
      {
        id: 2,
        title: 'Dune',
        year: 2021,
        tmdbId: 438631,
        path: '/backup/Dune',
        rootFolderPath: '/backup',
        status: 'released',
        monitored: true,
        qualityProfileId: 1,
        tags: [],
        hasFile: false,
      },
    ]);
    const get = toolsFor({ listMovies, listRootFolders: roots('/movies', '/backup') });
    const result = (await get('radarr_find_duplicate_movies').handler({})) as {
      total: number;
      exactDuplicates: Array<{ count: number }>;
      misplacedCopies: unknown[];
    };
    expect(result.total).toBe(2);
    expect(result.exactDuplicates).toHaveLength(1);
    expect(result.exactDuplicates[0]?.count).toBe(2);
    expect(result.misplacedCopies).toHaveLength(0);
  });

  it('find_duplicate_movies detects misplaced copies by title+year in different root folders', async () => {
    const listMovies = vi.fn().mockResolvedValue([
      {
        id: 1,
        title: 'Dune',
        year: 2021,
        tmdbId: 438631,
        path: '/movies/Dune',
        rootFolderPath: '/movies',
        status: 'released',
        monitored: true,
        qualityProfileId: 1,
        tags: [],
        hasFile: true,
      },
      {
        id: 2,
        title: 'Dune',
        year: 2021,
        tmdbId: 999999,
        path: '/backup/Dune',
        rootFolderPath: '/backup',
        status: 'released',
        monitored: true,
        qualityProfileId: 1,
        tags: [],
        hasFile: false,
      },
    ]);
    const get = toolsFor({ listMovies, listRootFolders: roots('/movies', '/backup') });
    const result = (await get('radarr_find_duplicate_movies').handler({})) as {
      total: number;
      exactDuplicates: unknown[];
      misplacedCopies: Array<{ count: number }>;
    };
    expect(result.total).toBe(2);
    expect(result.exactDuplicates).toHaveLength(0);
    expect(result.misplacedCopies).toHaveLength(1);
    expect(result.misplacedCopies[0]?.count).toBe(2);
  });

  it('find_duplicate_movies does not flag movies with same title+year in same root folder', async () => {
    const listMovies = vi.fn().mockResolvedValue([
      {
        id: 1,
        title: 'Dune',
        year: 2021,
        tmdbId: 438631,
        path: '/movies/Dune',
        rootFolderPath: '/movies',
        status: 'released',
        monitored: true,
        qualityProfileId: 1,
        tags: [],
        hasFile: true,
      },
      {
        id: 2,
        title: 'Dune',
        year: 2021,
        tmdbId: 999999,
        path: '/movies/Dune2',
        rootFolderPath: '/movies',
        status: 'released',
        monitored: true,
        qualityProfileId: 1,
        tags: [],
        hasFile: false,
      },
    ]);
    const get = toolsFor({ listMovies, listRootFolders: roots('/movies') });
    const result = (await get('radarr_find_duplicate_movies').handler({})) as {
      total: number;
      exactDuplicates: unknown[];
      misplacedCopies: Array<{ count: number }>;
    };
    expect(result.total).toBe(2);
    expect(result.exactDuplicates).toHaveLength(0);
    expect(result.misplacedCopies).toHaveLength(0);
  });

  it('find_duplicate_movies does not group unrelated non-Latin titles from the same year', async () => {
    const listMovies = vi.fn().mockResolvedValue([
      {
        ...movie,
        id: 1,
        title: '千と千尋の神隠し',
        year: 2001,
        tmdbId: 129,
        path: '/movies/千と千尋の神隠し',
        rootFolderPath: '/movies',
      },
      {
        ...movie,
        id: 2,
        title: '劇場版 名探偵コナン',
        year: 2001,
        tmdbId: 30140,
        path: '/anime/劇場版 名探偵コナン',
        rootFolderPath: '/anime',
      },
    ]);
    const get = toolsFor({ listMovies, listRootFolders: roots('/movies', '/anime') });
    const result = (await get('radarr_find_duplicate_movies').handler({})) as {
      exactDuplicates: unknown[];
      misplacedCopies: unknown[];
    };
    expect(result.exactDuplicates).toHaveLength(0);
    expect(result.misplacedCopies).toEqual([]);
  });

  it('find_duplicate_movies still groups copies of the same non-Latin title in different roots', async () => {
    const listMovies = vi.fn().mockResolvedValue([
      {
        ...movie,
        id: 1,
        title: '千と千尋の神隠し',
        year: 2001,
        tmdbId: 129,
        path: '/movies/千と千尋の神隠し',
        rootFolderPath: '/movies',
      },
      {
        ...movie,
        id: 2,
        title: '千と千尋の神隠し',
        year: 2001,
        tmdbId: 999999,
        path: '/anime/千と千尋の神隠し',
        rootFolderPath: '/anime',
      },
    ]);
    const get = toolsFor({ listMovies, listRootFolders: roots('/movies', '/anime') });
    const result = (await get('radarr_find_duplicate_movies').handler({})) as {
      misplacedCopies: Array<{ count: number; title: string }>;
    };
    expect(result.misplacedCopies).toHaveLength(1);
    expect(result.misplacedCopies[0]?.count).toBe(2);
    expect(result.misplacedCopies[0]?.title).toBe('千と千尋の神隠し');
  });

  it('find_duplicate_movies skips titles that normalize to nothing', async () => {
    const listMovies = vi.fn().mockResolvedValue([
      { ...movie, id: 1, title: '!!!', tmdbId: 1, path: '/movies/!!!', rootFolderPath: '/movies' },
      { ...movie, id: 2, title: '???', tmdbId: 2, path: '/backup/???', rootFolderPath: '/backup' },
    ]);
    const get = toolsFor({ listMovies, listRootFolders: roots('/movies', '/backup') });
    const result = (await get('radarr_find_duplicate_movies').handler({})) as {
      misplacedCopies: unknown[];
    };
    expect(result.misplacedCopies).toEqual([]);
  });

  it('find_duplicate_movies derives the root from path and the root folders when rootFolderPath is missing', async () => {
    const listMovies = vi.fn().mockResolvedValue([
      { ...movie, id: 1, tmdbId: 438631, path: '/movies/Dune (2021)' },
      { ...movie, id: 2, tmdbId: 999999, path: '/movies-4k/Dune (2021)' },
    ]);
    const listRootFolders = roots('/movies', '/movies-4k');
    const get = toolsFor({ listMovies, listRootFolders });
    const result = (await get('radarr_find_duplicate_movies').handler({})) as {
      misplacedCopies: Array<{ count: number; movies: Array<{ id: number }> }>;
    };
    expect(listRootFolders).toHaveBeenCalledTimes(1);
    expect(result.misplacedCopies).toHaveLength(1);
    expect(result.misplacedCopies[0]?.count).toBe(2);
    expect(result.misplacedCopies[0]?.movies.map((m) => m.id)).toEqual([1, 2]);
  });

  it('list_unmapped_folders returns flat array with rootFolderId', async () => {
    const listRootFolders = vi.fn().mockResolvedValue([
      {
        id: 1,
        path: '/movies',
        accessible: true,
        unmappedFolders: [
          { name: 'NewMovie1', path: '/movies/NewMovie1', relativePath: 'NewMovie1' },
          { name: 'NewMovie2', path: '/movies/NewMovie2', relativePath: 'NewMovie2' },
        ],
      },
      {
        id: 2,
        path: '/archive',
        accessible: true,
        unmappedFolders: [
          { name: 'OldMovie', path: '/archive/OldMovie', relativePath: 'OldMovie' },
        ],
      },
    ]);
    const get = toolsFor({ listRootFolders });
    const result = (await get('radarr_list_unmapped_folders').handler({})) as Array<{
      rootFolderId: number;
      rootFolderPath: string;
      folderName?: string;
      folderPath?: string;
    }>;
    expect(result).toHaveLength(3);
    expect(result[0]).toMatchObject({
      rootFolderId: 1,
      rootFolderPath: '/movies',
      folderName: 'NewMovie1',
    });
    expect(result[2]).toMatchObject({
      rootFolderId: 2,
      rootFolderPath: '/archive',
      folderName: 'OldMovie',
    });
  });

  it('import_folder calls runCommand with DownloadedMoviesScan and path', async () => {
    const runCommand = vi.fn().mockResolvedValue({
      id: 42,
      name: 'DownloadedMoviesScan',
      status: 'queued',
    });
    const get = toolsFor({ runCommand });
    const result = (await get('radarr_import_folder').handler({
      path: '/unmapped/NewMovie (2021)',
      confirm: true,
    })) as unknown as { commandId: number; status: string };
    expect(runCommand).toHaveBeenCalledWith({
      name: 'DownloadedMoviesScan',
      path: '/unmapped/NewMovie (2021)',
    });
    expect(result.commandId).toBe(42);
    expect(result.status).toBe('queued');
  });

  it('import_folder supports importMode parameter', async () => {
    const runCommand = vi.fn().mockResolvedValue({
      id: 43,
      name: 'DownloadedMoviesScan',
      status: 'queued',
    });
    const get = toolsFor({ runCommand });
    await get('radarr_import_folder').handler({
      path: '/unmapped/Movie (2020)',
      importMode: 'Move',
      confirm: true,
    });
    expect(runCommand).toHaveBeenCalledWith({
      name: 'DownloadedMoviesScan',
      path: '/unmapped/Movie (2020)',
      importMode: 'Move',
    });
  });
});

describe('Radarr file moves are queued, not synchronous', () => {
  const commands = (...list: Array<[number, string]>) =>
    list.map(([id, name]) => ({ id, name, status: 'queued' }));

  it('radarr_bulk_edit_movies with moveFiles returns the queued move command id', async () => {
    const bulkEditMovies = vi.fn().mockResolvedValue([
      { id: 1, title: 'One' },
      { id: 2, title: 'Two' },
    ]);
    const listCommands = vi
      .fn()
      .mockResolvedValueOnce(commands([10, 'RssSync']))
      .mockResolvedValueOnce(commands([10, 'RssSync'], [11, 'BulkMoveMovie']));
    const get = toolsFor({ bulkEditMovies, listCommands });

    const result = (await get('radarr_bulk_edit_movies').handler({
      movieIds: [1, 2],
      rootFolderPath: '/archive',
      moveFiles: true,
    })) as { updated: number; moveCommandId: number | null };

    expect(result).toMatchObject({ updated: 2, moveCommandId: 11 });
  });

  it('radarr_bulk_edit_movies returns moveCommandId null with a note when no move command was queued', async () => {
    const bulkEditMovies = vi.fn().mockResolvedValue([{ id: 1, title: 'One' }]);
    const listCommands = vi.fn().mockResolvedValue(commands([10, 'RssSync']));
    const get = toolsFor({ bulkEditMovies, listCommands });

    const result = await get('radarr_bulk_edit_movies').handler({
      movieIds: [1],
      rootFolderPath: '/archive',
      moveFiles: true,
    });

    expect(result).toMatchObject({
      moveCommandId: null,
      moveCommandNote: expect.stringMatching(/no move command/i),
    });
  });

  it('radarr_bulk_edit_movies does not read the command queue when files are not moved', async () => {
    const bulkEditMovies = vi.fn().mockResolvedValue([{ id: 1, title: 'One' }]);
    const listCommands = vi.fn();
    const get = toolsFor({ bulkEditMovies, listCommands });

    const result = await get('radarr_bulk_edit_movies').handler({
      movieIds: [1],
      monitored: false,
    });

    expect(listCommands).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty('moveCommandId');
  });

  it('radarr_bulk_edit_movies retried with the same ids returns the same shape and does not throw', async () => {
    const bulkEditMovies = vi.fn().mockResolvedValue([{ id: 1, title: 'One' }]);
    const listCommands = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(commands([11, 'BulkMoveMovie']))
      .mockResolvedValueOnce(commands([11, 'BulkMoveMovie']))
      .mockResolvedValueOnce(commands([11, 'BulkMoveMovie'], [12, 'BulkMoveMovie']));
    const get = toolsFor({ bulkEditMovies, listCommands });
    const args = { movieIds: [1], rootFolderPath: '/archive', moveFiles: true };

    const first = await get('radarr_bulk_edit_movies').handler(args);
    const second = await get('radarr_bulk_edit_movies').handler(args);

    expect(Object.keys(second as object).sort()).toEqual(Object.keys(first as object).sort());
    expect(first).toMatchObject({ moveCommandId: 11 });
    expect(second).toMatchObject({ moveCommandId: 12 });
  });

  it('radarr_update_movie with moveFiles returns the queued move command id', async () => {
    const getMovie = vi.fn().mockResolvedValue({
      id: 4,
      title: 'Arrival',
      path: '/movies/Arrival',
      folderName: 'Arrival',
      monitored: true,
      tags: [],
    });
    const updateMovie = vi
      .fn()
      .mockImplementation((_id: number, payload: unknown) => Promise.resolve(payload));
    const listCommands = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(commands([5, 'MoveMovie']));
    const get = toolsFor({ getMovie, updateMovie, listCommands });

    const result = await get('radarr_update_movie').handler({
      movieId: 4,
      rootFolderPath: '/archive',
      moveFiles: true,
    });

    expect(result).toMatchObject({ id: 4, moveCommandId: 5 });
    expect(updateMovie).toHaveBeenCalledWith(4, expect.anything(), { moveFiles: true });
  });

  it('describes the move as queued and points at the get_command tool', () => {
    const get = toolsFor({});
    for (const name of ['radarr_bulk_edit_movies', 'radarr_update_movie']) {
      expect(get(name).description).toMatch(/background command/);
      expect(get(name).description).toMatch(/radarr_get_command/);
    }
  });

  it('delete_movie_file previews the file and deletes nothing without confirm', async () => {
    const getMovieFile = vi.fn().mockResolvedValue({
      id: 9,
      movieId: 2,
      relativePath: 'a.mkv',
      path: '/media/a.mkv',
      size: 1024,
      dateAdded: '2026-01-01',
      quality: { quality: { id: 1, name: 'Bluray-1080p' } },
    });
    const deleteMovieFile = vi.fn();
    const get = toolsFor({ getMovieFile, deleteMovieFile });
    const result = (await get('radarr_delete_movie_file').handler({ movieFileId: 9 })) as {
      wouldDelete: Record<string, unknown>;
      confirmRequired: boolean;
    };
    expect(result.confirmRequired).toBe(true);
    expect(result.wouldDelete).toMatchObject({
      id: 9,
      movieId: 2,
      path: '/media/a.mkv',
      quality: 'Bluray-1080p',
    });
    expect(getMovieFile).toHaveBeenCalledWith(9);
    expect(deleteMovieFile).not.toHaveBeenCalled();
  });

  it('delete_movie_file deletes once with confirm=true', async () => {
    const deleteMovieFile = vi.fn().mockResolvedValue(undefined);
    const get = toolsFor({ deleteMovieFile });
    await get('radarr_delete_movie_file').handler({ movieFileId: 9, confirm: true });
    expect(deleteMovieFile).toHaveBeenCalledTimes(1);
    expect(deleteMovieFile).toHaveBeenCalledWith(9);
  });

  it('list_movies rootFolder also matches a subfolder of a root', async () => {
    const at = (id: number, path: string) => ({ ...movie, id, title: `Movie ${id}`, path });
    const listMovies = vi
      .fn()
      .mockResolvedValue([at(1, '/media/movies/Anime/Akira'), at(2, '/media/movies/Other')]);
    const get = toolsFor({ listMovies });

    const sub = (await get('radarr_list_movies').handler({
      rootFolder: '/media/movies/Anime',
    })) as unknown as {
      movies: { id: number }[];
    };
    expect(sub.movies.map((m) => m.id)).toEqual([1]);

    const root = (await get('radarr_list_movies').handler({
      rootFolder: '/media/movies',
    })) as unknown as {
      movies: { id: number }[];
    };
    expect(root.movies.map((m) => m.id)).toEqual([1, 2]);
  });
});
