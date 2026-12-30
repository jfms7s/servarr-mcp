# Changelog

## v2.2.0 (2026-12-30)

A release-date filter for TMDB discovery. No breaking changes; tool names and counts are unchanged.

### Added

- `overseerr_discover_movies` takes `releaseDateFrom` and `releaseDateTo` (`YYYY-MM-DD`, both inclusive), so a model can ask for the popular movies of one month. The date is TMDB's first release anywhere, in cinemas or on streaming.

### Fixed

- A tool description names another product's tool only when that tool is registered.

## v2.1.0 (2026-12-21)

MCP prompts and server instructions, Sonarr monitoring controls, and descriptions that steer models to the library tools. No breaking changes; tool names and counts are unchanged.

### Added

- Server instructions: at initialize the server sends MCP `instructions`, a few lines on which product answers which question. Sonarr/Radarr are the library and its calendars, Overseerr is TMDB discovery and requests, downloads are in the queues and Transmission, and the model asks before anything that changes something. They are built from the registered tools, so tool groups, the read-only mode and the read-only token narrow them. Open WebUI adds them to the system prompt of every chat using the server.
- MCP prompts `queue-triage`, `whats-on-this-week` and `free-up-space`, built from the registered tools (Claude Code lists them as slash commands).
- `sonarr_add_series` takes `monitor`, `seriesType` and `monitorNewItems`; `sonarr_update_series` takes `seasons` (per-season monitored flags, validated before the update) and `monitorNewItems`.

### Changed

- Tool descriptions: Overseerr's discover, trending, search and media tools say they are TMDB, not the user's library, and name the Sonarr/Radarr tool to use instead, only when that tool is registered. The Sonarr/Radarr calendars say they answer what came out this week, and the arr lookups say they search TheTVDB/TMDB, not the library.
- Images are built and pushed only for `v*` tags; `latest` is the newest release.

### Fixed

- An error message no longer includes a base URL that is not http(s) (for example `admin:hunter2@host`), which could leak a password. `loadConfig` already rejected such URLs.

## v2.0.0 (2026-12-18)

Tool groups, a read-only mode and an optional read-only token; with none of the new settings, every tool is registered as before. A major release because `radarr_import_folder` and `sonarr_import_folder` now import nothing without `confirm: true`: callers that imported a folder in one call get a preview instead.

### Added

- Tool groups: every tool now carries a `group` (`read`, `add`, `manage`, `destroy`, or Prowlarr's `grab`) next to its `effect`. `SERVARR_MCP_TOOL_GROUPS` (`<product>:<group>` list, `*` wildcards; `servarr` names the cross-product tools) picks which ones are registered. Unset, every tool is registered, as before.
- `SERVARR_MCP_READ_ONLY=true` registers only tools that change nothing, on both transports.
- `SERVARR_MCP_TOKEN_READONLY`: an optional second HTTP bearer token whose requests see only the read tools of the registered set.
- The startup log reads `N of M tools from … (groups: …, read-only: …)`, plus the read-only token's count when one is set. A group selection that leaves no tool fails startup (exit 2); a read-only token that would see no tools, or one set on stdio, logs a warning.

### Changed

- `radarr_import_folder` and `sonarr_import_folder` take a `confirm` flag. In every `importMode`, a call without `confirm: true` posts no `DownloadedMoviesScan` / `DownloadedEpisodesScan` and returns the candidates `*_manual_import` lists for the folder, with a note: the tool sends no download-client id, so `Auto` should be treated as `Move`; `Move` takes the files out of the source folder (and the service may remove the emptied folder), which breaks a torrent still seeding from it; `Copy` leaves the source but, like the other modes, can replace an existing library file the service counts as an upgrade. The listing matches each file on its own while the scan matches by folder, so the scan's result can differ; `*_manual_import` gives file-by-file control. Callers that imported a folder in one call now need `confirm: true`.

## v1.2.0 (2026-12-02)

Runtime and dependency upgrades; no tool changes.

### Changed

- Node 24 LTS: the image is `node:24-alpine`, CI runs on 24 and `engines.node` is `>=24` (was `>=22`). Running from source on Node 22 is no longer supported.
- Dependencies: express 5.3, @hono/node-server 2.1.8, and lockfile fixes for the open security advisories (vite, @vitest/mocker, source-map-js, cross-spawn).
- Development: vitest 5, msw 3, eslint 10, vite 8.

## v1.1.0 (2026-11-04)

Adds Transmission: four tools, enabled by `TRANSMISSION_URL` alone (96 tools with the four arrs, 97 with Tautulli). Nothing is removed or renamed.

### Added

- `transmission_list_torrents`: status, progress, peers, tracker or local errors (such as a full disk) and ratio, with filters `hash` (an arr queue item's `downloadId`), `nameContains`, `stalled`, `errored`, `seeding` and `ratioAbove`; paginated.
- `transmission_get_torrent`: one torrent by hash, with download directory, labels and each tracker's last announce result.
- `transmission_control_torrents`: start, start_now, stop, verify or reannounce up to 50 torrents; fails before acting if a hash is unknown.
- `transmission_remove_torrent` (destructive): previews and removes nothing without `confirm: true`; the files stay unless `deleteData: true`.
- Config: `TRANSMISSION_URL` (no API key), and optional `TRANSMISSION_USERNAME` / `TRANSMISSION_PASSWORD` for HTTP Basic auth (both or neither). Anyone who can reach the server can start, stop and remove torrents once it is set.

## v1.0.0 (2026-11-03)

A major release: 18 overlapping tools are merged into 6, with no capability lost, and two manual-import tools are added. 108 tools become 92 (93 with Tautulli). Saved client allowlists, prompts and notes that name a removed tool need the new name.

### Breaking: renamed and merged tools

| Old tool(s) | New tool and arguments |
|---|---|
| `overseerr_get_request_count` | `overseerr_list_requests` with `includeCounts: true` (adds `counts`; no extra call without it) |
| `prowlarr_get_system_status`, `prowlarr_get_health`, `prowlarr_get_indexer_stats`, `prowlarr_get_indexer_status` | `prowlarr_get_status` → `{ system, health, indexers }` (indexer stats and backoff joined per indexer, shaped) |
| `sonarr_get_system_status`, `sonarr_get_health`, `sonarr_get_disk_space` | `sonarr_get_status` → `{ system, health, disks }` |
| `radarr_get_system_status`, `radarr_get_health`, `radarr_get_disk_space` | `radarr_get_status` → `{ system, health, disks }` |
| `sonarr_list_quality_profiles`, `sonarr_list_root_folders`, `sonarr_list_tags` | `sonarr_list_options` → `{ qualityProfiles, rootFolders, tags }` |
| `radarr_list_quality_profiles`, `radarr_list_root_folders`, `radarr_list_tags` | `radarr_list_options` → `{ qualityProfiles, rootFolders, tags }` |
| `overseerr_get_movie_recommendations`, `overseerr_get_similar_movies` | `overseerr_get_related { mediaType: 'movie', id, relation: 'recommendations' \| 'similar', page?, language? }` |
| `overseerr_get_tv_recommendations`, `overseerr_get_similar_tv` | `overseerr_get_related { mediaType: 'tv', id, relation, page?, language? }` |
| `overseerr_get_movie_ratings` | `overseerr_get_movie` (now returns `ratings`, or `ratingsUnavailable` when Overseerr has none) |
| `overseerr_get_tv_ratings` | `overseerr_get_tv` (now returns `ratings`, or `ratingsUnavailable`) |
| `overseerr_get_person_credits` | `overseerr_get_person` (now returns `credits`, newest first, `limit` default 50, with totals) |

The status tools now return shaped records: the raw `/system/status`, `/health`, `/diskspace`, `/indexerstats` and `/indexerstatus` payloads are no longer passed through.

### Added

- `sonarr_manual_import` and `radarr_manual_import` (destructive, two-stage): list the files of a stuck download (`downloadId`) or a `folder` with the arr's mapping and rejection reasons; with `confirm: true` and `files`, queue one `ManualImport` built from the arr's own candidates. Rejected files need `overrideRejections: true`; files that would replace one already in the library need `replaceExisting: true`. Checked live against throwaway Sonarr 4.0.20 and Radarr 6.4.4 containers (folder imports; the `downloadId` path is covered by tests only).

### Changed

- `overseerr_create_request`, `radarr_add_movie` and `sonarr_add_series` say when to use which: household requests go through Overseerr so they're tracked and approved; the arr add tools are for direct adds by the owner.
