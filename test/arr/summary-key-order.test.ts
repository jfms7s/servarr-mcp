// MCP clients see the summaries as JSON, so their key order is part of the output. The
// Radarr and Sonarr summarisers below share their bodies through src/arr/shape.ts, with the
// product's ids spread in; these pin each one's key order as it was before the sharing.
import { describe, expect, it } from 'vitest';
import * as radarr from '../../src/radarr/shape.js';
import * as sonarr from '../../src/sonarr/shape.js';

// Bare records: the summaries keep a key even when its value is undefined.
const bare = <T>(fields: object = {}): T => fields as T;

describe('summary key order', () => {
  it('keeps the Radarr summaries in order', () => {
    expect({
      queue: Object.keys(radarr.summarizeQueueRecord(bare({ size: 0 }))),
      history: Object.keys(radarr.summarizeHistoryRecord(bare())),
      blocklist: Object.keys(radarr.summarizeBlocklistRecord(bare())),
      manualImport: Object.keys(radarr.summarizeManualImportCandidate(bare())),
    }).toMatchInlineSnapshot(`
      {
        "blocklist": [
          "id",
          "movieId",
          "sourceTitle",
          "date",
          "protocol",
          "indexer",
        ],
        "history": [
          "id",
          "movieId",
          "sourceTitle",
          "eventType",
          "date",
          "data",
        ],
        "manualImport": [
          "path",
          "size",
          "quality",
          "languages",
          "releaseGroup",
          "movie",
          "replacesExistingFile",
          "rejections",
        ],
        "queue": [
          "id",
          "movieId",
          "title",
          "status",
          "trackedDownloadStatus",
          "trackedDownloadState",
          "downloadId",
          "percentComplete",
          "timeleft",
          "indexer",
          "downloadClient",
          "errorMessage",
          "statusMessages",
        ],
      }
    `);
  });

  it('keeps the Sonarr summaries in order', () => {
    expect({
      queue: Object.keys(sonarr.summarizeQueueRecord(bare({ size: 0 }))),
      history: Object.keys(sonarr.summarizeHistoryRecord(bare())),
      blocklist: Object.keys(sonarr.summarizeBlocklistRecord(bare())),
      manualImport: Object.keys(sonarr.summarizeManualImportCandidate(bare())),
    }).toMatchInlineSnapshot(`
      {
        "blocklist": [
          "id",
          "seriesId",
          "sourceTitle",
          "date",
          "protocol",
          "indexer",
        ],
        "history": [
          "id",
          "episodeId",
          "seriesId",
          "sourceTitle",
          "eventType",
          "date",
          "data",
        ],
        "manualImport": [
          "path",
          "size",
          "quality",
          "languages",
          "releaseGroup",
          "series",
          "seasonNumber",
          "episodes",
          "replacesExistingFile",
          "rejections",
        ],
        "queue": [
          "id",
          "seriesId",
          "episodeId",
          "title",
          "status",
          "trackedDownloadStatus",
          "trackedDownloadState",
          "downloadId",
          "percentComplete",
          "timeleft",
          "indexer",
          "downloadClient",
          "errorMessage",
          "statusMessages",
        ],
      }
    `);
  });
});
