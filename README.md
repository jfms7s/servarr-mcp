# servarr-mcp

An MCP server exposing Sonarr, Radarr, Prowlarr, and Overseerr to an LLM client. Connect Claude or another MCP-compatible LLM to your media stack and ask it to search for content, manage your library, check download status, and more — all via natural language.

This server reaches Sonarr and Radarr at their `/api/v3` endpoints, and Prowlarr at `/api/v1`. (Note: Sonarr's published documentation often references "v5" in the URL, but that is the *application* version, not the API version — use v3.)

**Important:** This server grants any connected MCP client full read/write access to your media stack, including the ability to permanently delete series, movies, and files on disk. Any LLM you connect can invoke destructive tools. Understand this before enabling it, and configure your MCP client with appropriate safeguards.

## Install

**Prerequisites:** Node.js 24 or later.

### From Source

Clone the repository, install dependencies, and build:

```bash
git clone https://github.com/jfms7s/servarr-mcp.git
cd servarr-mcp
npm ci
npm run build
```

Then run the server:

```bash
node dist/index.js
```

The server will start on a stdio interface, expecting MCP protocol messages. Use this command in your MCP client's configuration (see the Claude Desktop / Claude Code Setup section below).

### With Docker

Use the published container image (`linux/amd64` and `linux/arm64`), pinned to a release tag (`vX.Y.Z`; see the [latest release](https://github.com/jfms7s/servarr-mcp/releases/latest)), or `latest`, which is the newest release (images are built only from release tags):

```bash
docker run --rm -p 3000:3000 \
  -e SERVARR_MCP_TOKEN=your-token-of-32-or-more-characters \
  -e SONARR_URL=http://sonarr:8989 \
  -e SONARR_API_KEY=your-sonarr-api-key \
  -e RADARR_URL=http://radarr:7878 \
  -e RADARR_API_KEY=your-radarr-api-key \
  -e PROWLARR_URL=http://prowlarr:9696 \
  -e PROWLARR_API_KEY=your-prowlarr-api-key \
  -e SEERR_URL=http://seerr:5055 \
  -e SEERR_API_KEY=your-seerr-api-key \
  ghcr.io/jfms7s/servarr-mcp:vX.Y.Z
```

**Note:** The image defaults to the HTTP transport (`SERVARR_MCP_TRANSPORT=http`), which requires `SERVARR_MCP_TOKEN` — without it the container exits at startup. The URLs must be reachable from *inside* the container: `localhost` there is the container itself, not your host. Use the arr containers' names on a shared Docker network (as above), or their LAN addresses. For many variables, use `--env-file`:

```bash
docker run --rm -p 3000:3000 --env-file .env ghcr.io/jfms7s/servarr-mcp:latest
```

Where `.env` contains your configuration lines (one per line: `VAR_NAME=value`).

#### Building the Docker Image Locally

If you want to build the image locally:

```bash
docker build -t servarr-mcp .
docker run --rm -p 3000:3000 --env-file .env servarr-mcp
```

## Configuration

The server reads configuration from environment variables. Each product is **independently optional** — you can configure only the ones you use. The server will fail to start only if *no* products are configured.

| Variable | Example | Required | Purpose |
|----------|---------|----------|---------|
| `SONARR_URL` | `http://localhost:8989` | No | Base URL of your Sonarr instance |
| `SONARR_API_KEY` | `abc123def456` | Only if `SONARR_URL` is set | API key from Sonarr Settings → General |
| `RADARR_URL` | `http://localhost:7878` | No | Base URL of your Radarr instance |
| `RADARR_API_KEY` | `abc123def456` | Only if `RADARR_URL` is set | API key from Radarr Settings → General |
| `PROWLARR_URL` | `http://localhost:9696` | No | Base URL of your Prowlarr instance |
| `PROWLARR_API_KEY` | `abc123def456` | Only if `PROWLARR_URL` is set | API key from Prowlarr Settings → General |
| `SEERR_URL` | `http://localhost:5055` | No | Base URL of your Seerr (or Overseerr) instance |
| `SEERR_API_KEY` | `abc123def456` | Only if `SEERR_URL` is set | API key from Seerr/Overseerr Settings → General. It is admin-level, so the model can file or reassign requests as any user through `userId` |
| `OVERSEERR_URL` / `OVERSEERR_API_KEY` | | No | Older names for `SEERR_URL` / `SEERR_API_KEY`, still accepted. If both pairs are set they must hold the same URL (after trimming a trailing `/`) and key, or the server refuses to start |
| `TAUTULLI_URL` | `http://localhost:8181` | No | Base URL of your Tautulli instance. Tautulli has no tools of its own: it feeds `servarr_media_cleanup_report`, so it also needs Radarr or Sonarr configured, or the server refuses to start |
| `TAUTULLI_API_KEY` | `abc123def456` | Only if `TAUTULLI_URL` is set | API key from Tautulli Settings → Web Interface → API. Tautulli takes it as a query parameter; the server redacts it from every Tautulli error |
| `TRANSMISSION_URL` | `http://localhost:9091` | No | Base URL of your Transmission daemon (the server adds `/transmission/rpc`). Transmission has no API key, so the URL alone enables its four tools. Anyone who can reach this server can then start, stop and remove torrents |
| `TRANSMISSION_USERNAME` / `TRANSMISSION_PASSWORD` | | Both or neither | Only when the daemon has RPC authentication on (HTTP Basic). Neither is echoed in an error |
| `SERVARR_MCP_TRANSPORT` | `stdio` or `http` | No | Transport mode (default `stdio`). `both` was removed in v0.8.0 and now fails startup |
| `SERVARR_MCP_PORT` | `3000` | No | Port for HTTP transport (default `3000`) |
| `SERVARR_MCP_HOST` | `*` | No | Address the HTTP transport binds to: an IP address, or `*` for every interface, IPv4 and IPv6 (default `127.0.0.1`; the Docker image sets `*`) |
| `SERVARR_MCP_TOKEN` | output of `openssl rand -hex 32` | Required if transport is `http` | Bearer token for HTTP client authentication. Use at least 32 characters; a shorter token still works but logs a warning at startup |
| `SERVARR_MCP_TOKEN_READONLY` | output of `openssl rand -hex 32` | No | A second bearer token, HTTP only. A request with it sees only the read tools (`readOnlyHint: true`) of the tools the server registers, never more than `SERVARR_MCP_TOKEN` sees. Must differ from `SERVARR_MCP_TOKEN`; the same 32-character warning applies. On stdio it is ignored, with a startup warning. Unset means one token, as before |
| `SERVARR_MCP_TOOL_GROUPS` | `*:read,*:add,overseerr:*` | No | Which tool groups to register, as a comma list of `<product>:<group>`; `*` matches any product or group (see [Tool groups](#tool-groups)). Default: every tool. An unknown product or group fails startup |
| `SERVARR_MCP_READ_ONLY` | `true` | No | `true` registers only tools that change nothing, on every transport, whatever `SERVARR_MCP_TOOL_GROUPS` says. `true` or `false` (default `false`); anything else fails startup |

Each `*_URL` must start with `http://` or `https://` and carry no credentials, query string or fragment; the server refuses to start otherwise. `SERVARR_MCP_PORT` must be a plain integer.

### Tool groups

Every tool belongs to one product and one group, and `SERVARR_MCP_TOOL_GROUPS` picks which product/group pairs get registered:

| Group | What is in it |
|---|---|
| `read` | Every tool that changes nothing: lists, lookups, release and indexer searches, reports |
| `add` | Bringing something in: `*_add_*`, `sonarr_grab_release` / `radarr_grab_release`, `*_run_command`, `prowlarr_test_indexer`, `overseerr_create_request`, `overseerr_retry_request` |
| `manage` | Changing what is there: `*_update_*`, `*_bulk_edit_*`, `*_import_folder`, `*_manual_import`, `sonarr_monitor_episodes`, `overseerr_update_request_status`, `transmission_control_torrents` |
| `destroy` | Deleting: every `*_delete_*`, and `transmission_remove_torrent` |
| `grab` | Prowlarr only: `prowlarr_grab_release`, which sends a release to a download client without going through Sonarr or Radarr |

The products are `sonarr`, `radarr`, `prowlarr`, `overseerr`, `transmission`, and `servarr` for the cross-product tools (`servarr_trace_title`, `servarr_media_cleanup_report`). Examples:

- `*:read,*:add,*:manage,overseerr:destroy`: everything but the Sonarr, Radarr and Transmission deletes and Prowlarr's direct grab. A sensible setting for a general-purpose client.
- `*:read`: the same tools as `SERVARR_MCP_READ_ONLY=true`.
- `sonarr:*,servarr:read`: Sonarr only, plus the cross-product reports.

Only configured products have tools to register, so naming an unconfigured product is not an error; a selection that leaves no tool at all fails startup. The startup log shows what was kept, for example `servarr-mcp: 88 of 98 tools from Sonarr, … (groups: *:read,*:add,*:manage,overseerr:destroy, read-only: false)`.

**Self-signed or private-CA certificates.** If an arr serves HTTPS with a certificate your system doesn't trust, mount the CA certificate and set `NODE_EXTRA_CA_CERTS=/path/to/ca.pem` (in a container, mount the file and set the variable in its environment). Never set `NODE_TLS_REJECT_UNAUTHORIZED=0`: it turns off certificate checks for every connection, including the ones carrying your API keys.

### Example: Sonarr and Prowlarr only

If you only want to use Sonarr and Prowlarr, set only these:

```bash
export SONARR_URL=http://localhost:8989
export SONARR_API_KEY=your-sonarr-key
export PROWLARR_URL=http://localhost:9696
export PROWLARR_API_KEY=your-prowlarr-key
node dist/index.js
```

The server will register only the Sonarr and Prowlarr tools and start normally. Radarr and Overseerr tools will not be available.

## Claude Desktop / Claude Code Setup

### From Source

Add this to your `claude_desktop_config.json` or Claude Code MCP server configuration:

```json
{
  "mcpServers": {
    "servarr": {
      "command": "node",
      "args": ["/path/to/servarr-mcp/dist/index.js"],
      "env": {
        "SONARR_URL": "http://localhost:8989",
        "SONARR_API_KEY": "your-sonarr-api-key",
        "RADARR_URL": "http://localhost:7878",
        "RADARR_API_KEY": "your-radarr-api-key",
        "PROWLARR_URL": "http://localhost:9696",
        "PROWLARR_API_KEY": "your-prowlarr-api-key",
        "SEERR_URL": "http://localhost:5055",
        "SEERR_API_KEY": "your-seerr-api-key"
      }
    }
  }
}
```

Replace `/path/to/servarr-mcp/dist/index.js` with the absolute path to the built server in your cloned repository. Replace `your-*-api-key` with your actual API keys from each application's Settings → General → API Key.

### With Docker

```json
{
  "mcpServers": {
    "servarr": {
      "command": "docker",
      "args": [
        "run",
        "--rm",
        "-i",
        "--add-host=host.docker.internal:host-gateway",
        "--env",
        "SERVARR_MCP_TRANSPORT=stdio",
        "--env",
        "SONARR_URL=http://host.docker.internal:8989",
        "--env",
        "SONARR_API_KEY=your-sonarr-api-key",
        "--env",
        "RADARR_URL=http://host.docker.internal:7878",
        "--env",
        "RADARR_API_KEY=your-radarr-api-key",
        "--env",
        "PROWLARR_URL=http://host.docker.internal:9696",
        "--env",
        "PROWLARR_API_KEY=your-prowlarr-api-key",
        "--env",
        "SEERR_URL=http://host.docker.internal:5055",
        "--env",
        "SEERR_API_KEY=your-seerr-api-key",
        "ghcr.io/jfms7s/servarr-mcp:latest"
      ]
    }
  }
}
```

Two things differ from the source setup. `SERVARR_MCP_TRANSPORT=stdio` is required: the image defaults to HTTP, and without the override it would neither speak stdio nor start at all (HTTP needs a token). And `localhost` inside the container is the container itself, so the arr apps on your host are reached through `host.docker.internal`, which the `--add-host` flag maps to the host on Linux (Docker Desktop provides it already). Replace `your-*-api-key` with your actual API keys from each application's Settings → General → API Key.

## Remote / HTTP Deployment

For a remote setup (e.g., accessing Sonarr from a separate machine), use the HTTP transport:

### From Source

```bash
export SERVARR_MCP_TRANSPORT=http
export SERVARR_MCP_PORT=3000
export SERVARR_MCP_TOKEN="$(openssl rand -hex 32)"   # at least 32 characters
export SERVARR_MCP_HOST='*'   # every interface; the default 127.0.0.1 lets only this machine connect
node dist/index.js
```

### With Docker

```bash
docker run --rm -p 3000:3000 \
  -e SERVARR_MCP_TRANSPORT=http \
  -e SERVARR_MCP_PORT=3000 \
  -e SERVARR_MCP_TOKEN=your-shared-bearer-token-of-32-or-more-characters \
  -e SONARR_URL=http://sonarr:8989 \
  -e SONARR_API_KEY=your-sonarr-api-key \
  ghcr.io/jfms7s/servarr-mcp:latest
```

Run from source, the server listens on `127.0.0.1` unless `SERVARR_MCP_HOST` says otherwise, so set `SERVARR_MCP_HOST='*'` (every interface) or a specific address to reach it from another machine. The Docker image sets `SERVARR_MCP_HOST=*`, so a container listens on all of its interfaces, IPv4 and IPv6, as before. Either way it is authenticated with a bearer token: `SERVARR_MCP_TOKEN`, plus `SERVARR_MCP_TOKEN_READONLY` for clients that only need to read. Control which interfaces can reach it using your container networking, firewall, or reverse proxy configuration.

Two routes are served:

| Route | Auth | Purpose |
| --- | --- | --- |
| `/mcp` | Bearer token required | The MCP endpoint |
| `/healthz` | None | Liveness/readiness probes; returns `200 ok` |

`/healthz` is deliberately unauthenticated so an orchestrator's probes can reach it — a probe cannot present a token, and `/mcp` answers an unauthenticated request with `401`, which a probe reads as a failing container. It reports only that this process is still serving. It deliberately does *not* check your Sonarr, Radarr or Prowlarr instances, so an outage in one of those will not get this container restarted or pulled out of service.

### ⚠️ Security Warning

**The HTTP transport is dangerous.** It uses a single shared bearer token for authentication and grants full read/write access to your entire media stack, including the ability to delete series, movies, and files on disk. **Never expose this over the open internet.** The HTTP interface must be:

1. Behind a VPN
2. Protected by a reverse proxy with additional authentication (e.g., basic auth, OAuth)
3. On a trusted LAN only

A compromised bearer token gives an attacker complete control to delete your library. Use HTTP only in environments you fully control.

Narrow what a token can do:

- Give clients that only need to look things up `SERVARR_MCP_TOKEN_READONLY` instead of the full token. Such a request is served only the read tools; a write or delete tool is unknown to it.
- Set `SERVARR_MCP_TOOL_GROUPS` (for example `*:read,*:add,*:manage,overseerr:destroy`) so the deletes and Prowlarr's direct grab are not registered at all, or `SERVARR_MCP_READ_ONLY=true` for a server that can change nothing. Both apply to every client of the server, stdio included.

## Tools

This server exposes 92 tools across the four arr products, plus 4 for Transmission, `servarr_trace_title` when Sonarr or Radarr is configured, and `servarr_media_cleanup_report` when Tautulli is configured (98 with everything).

### Sonarr (31 tools)

| Tool | Purpose |
|------|---------|
| `sonarr_list_series` | List series, filterable by root folder, genre, series type, title and monitored state; paginated (default 50); `includeOverview` adds plot summaries |
| `sonarr_get_series` | Get one series: summary, every season's monitored state and counts, root folder (`full: true` for the raw record) |
| `sonarr_lookup_series` | Search TheTVDB for series matching a search term |
| `sonarr_add_series` | Add a new series to Sonarr; choose which episodes to monitor (`monitor`, default `all`), the `seriesType` and `monitorNewItems` |
| `sonarr_delete_series` | **Destructive:** Remove a series from Sonarr; deleting files requires an explicit confirm flag |
| `sonarr_update_series` | Update series settings, including **root folder** and series type, with an explicit choice to move the files on disk or not; monitor or unmonitor whole seasons with `seasons`, and set `monitorNewItems` |
| `sonarr_list_episodes` | List episodes for a series or season; paginated (`limit` default 100, `offset`); `includeOverview` adds plot summaries |
| `sonarr_get_episode` | Get one episode with its file summary (`full: true` for the raw record) |
| `sonarr_monitor_episodes` | Set monitored state for one or more episodes |
| `sonarr_list_episode_files` | List downloaded episode files for a series; paginated (`limit` default 100, `offset`) |
| `sonarr_delete_episode_file` | **Destructive:** Permanently delete an episode file (needs `confirm: true`; otherwise previews the file) |
| `sonarr_get_queue` | List items downloading or awaiting import, with the import status and download id |
| `sonarr_delete_queue_item` | **Destructive:** Remove an item from the download queue |
| `sonarr_search_releases` | Interactive search for an episode or season pack, with Sonarr's rank and rejection reasons |
| `sonarr_grab_release` | Download a specific release from a search; Sonarr tracks and imports it |
| `sonarr_get_calendar` | List episodes airing in a date range; paginated (`limit` default 100, `offset`) |
| `sonarr_get_history` | List download, import, and grab event history |
| `sonarr_get_wanted_missing` | List wanted but missing episodes |
| `sonarr_get_wanted_cutoff` | List episodes below the quality cutoff (upgrades), with the current quality |
| `sonarr_get_blocklist` | List releases on the blocklist |
| `sonarr_delete_blocklist_item` | **Destructive:** Remove a release from the blocklist |
| `sonarr_run_command` | Trigger a background command (search, rescan, refresh); the library-wide missing search needs `confirm: true` |
| `sonarr_get_command` | Poll the status of a background command |
| `sonarr_list_options` | List quality profiles, root folders (free space, unmapped folder count) and tags, the ids the add, update and bulk-edit tools take |
| `sonarr_bulk_edit_series` | Change root folder, quality profile, series type, monitored state or tags on many series at once |
| `sonarr_list_unmapped_folders` | List folders on disk under each root folder that Sonarr has no series for |
| `sonarr_import_folder` | **Destructive:** Scan a folder and import any episode files found into an existing series; lists the candidate files and imports nothing without `confirm: true` |
| `sonarr_manual_import` | **Destructive:** List the files of a stuck download or folder with Sonarr's mapping and rejection reasons; with `confirm: true` and `files`, import them (rejected ones need `overrideRejections: true`) |
| `sonarr_get_rename_preview` | Preview the folder and file names a rename would produce, without renaming |
| `sonarr_find_duplicate_series` | Report series present under more than one root folder |
| `sonarr_get_status` | Get Sonarr version, health warnings and disk space on drives containing series, in one call |

### Radarr (29 tools)

| Tool | Purpose |
|------|---------|
| `radarr_list_movies` | List movies, filterable by root folder, genre, title, file and monitored state; paginated (default 50); `includeOverview` adds plot summaries |
| `radarr_get_movie` | Get one movie: summary, root folder, minimum availability, file summary (`full: true` for the raw record) |
| `radarr_lookup_movie` | Search TMDB for movies matching a search term |
| `radarr_add_movie` | Add a new movie to Radarr |
| `radarr_update_movie` | Update movie settings, including **root folder**, with an explicit choice to move the files on disk or not |
| `radarr_delete_movie` | **Destructive:** Remove a movie from Radarr; deleting files requires an explicit confirm flag |
| `radarr_list_movie_files` | List downloaded movie files for a movie |
| `radarr_delete_movie_file` | **Destructive:** Permanently delete a movie file (needs `confirm: true`; otherwise previews the file) |
| `radarr_get_calendar` | List movies with releases in a date range; paginated (`limit` default 100, `offset`) |
| `radarr_get_queue` | List items downloading or awaiting import, with the import status and download id |
| `radarr_delete_queue_item` | **Destructive:** Remove an item from the download queue |
| `radarr_search_releases` | Interactive search for a movie, with Radarr's rank and rejection reasons |
| `radarr_grab_release` | Download a specific release from a search; Radarr tracks and imports it |
| `radarr_get_history` | List download, import, and grab event history |
| `radarr_get_wanted_missing` | List wanted but missing movies |
| `radarr_get_wanted_cutoff` | List movies below the quality cutoff (upgrades), with the current quality |
| `radarr_get_blocklist` | List releases on the blocklist |
| `radarr_delete_blocklist_item` | **Destructive:** Remove a release from the blocklist |
| `radarr_list_collections` | List all movie collections |
| `radarr_run_command` | Trigger a background command (search, rescan, refresh); the library-wide missing search needs `confirm: true` |
| `radarr_get_command` | Poll the status of a background command |
| `radarr_list_options` | List quality profiles, root folders (free space, unmapped folder count) and tags, the ids the add, update and bulk-edit tools take |
| `radarr_bulk_edit_movies` | Change root folder, quality profile, monitored state or tags on many movies at once |
| `radarr_list_unmapped_folders` | List folders on disk under each root folder that Radarr has no movie for |
| `radarr_import_folder` | **Destructive:** Scan a folder and import any movie file found into an existing movie; lists the candidate files and imports nothing without `confirm: true` |
| `radarr_manual_import` | **Destructive:** List the files of a stuck download or folder with Radarr's mapping and rejection reasons; with `confirm: true` and `files`, import them (rejected ones need `overrideRejections: true`) |
| `radarr_get_rename_preview` | Preview the folder and file names a rename would produce, without renaming |
| `radarr_find_duplicate_movies` | Report films present under more than one root folder |
| `radarr_get_status` | Get Radarr version, health warnings and disk space on drives containing movies, in one call |

### Prowlarr (11 tools)

| Tool | Purpose |
|------|---------|
| `prowlarr_search` | Search configured indexers for releases |
| `prowlarr_grab_release` | Send a release to the download client (bypasses Sonarr/Radarr tracking) |
| `prowlarr_list_indexers` | List configured indexers with protocol and status |
| `prowlarr_get_indexer` | Get one indexer: summary, app profile, tags and its settings as name/value pairs |
| `prowlarr_test_indexer` | Test connectivity of an indexer |
| `prowlarr_get_status` | Get version, health checks and per-indexer query/grab/failure counts and backoff, in one call |
| `prowlarr_list_categories` | List newznab categories supported by indexers |
| `prowlarr_get_history` | Get history of indexer queries and grabs |
| `prowlarr_list_applications` | List *arr applications synced by Prowlarr |
| `prowlarr_list_download_clients` | List download clients configured in Prowlarr |
| `prowlarr_run_command` | Run administrative commands (sync, health check) |

### Overseerr (21 tools)

Overseerr and Jellyseerr merged into [Seerr](https://github.com/seerr-team/seerr), which keeps the Overseerr `/api/v1`. These tools work against either; they keep the `overseerr_` prefix so existing prompts and client registrations don't break. New Overseerr-only tools are on hold until the move to Seerr.

| Tool | Purpose |
|------|---------|
| `overseerr_search` | Search Overseerr for movies, TV shows, and people by title |
| `overseerr_discover_movies` | Discover popular movies from TMDB, optionally by genre and by release date (`releaseDateFrom` and `releaseDateTo`, both inclusive) |
| `overseerr_discover_tv` | Discover popular and upcoming TV shows from TMDB |
| `overseerr_get_trending` | List currently trending movies and TV shows |
| `overseerr_get_movie` | Get a summary of Overseerr/TMDB details for one movie (titles, truncated overview, dates, runtime, votes, genres, request/availability status, Rotten Tomatoes and IMDb ratings) |
| `overseerr_get_tv` | Get a summary of Overseerr/TMDB details for one TV series (names, truncated overview, air dates, season/episode counts, votes, genres, request/availability status, Rotten Tomatoes ratings) |
| `overseerr_get_related` | Get TMDB `recommendations` or `similar` titles for a movie or TV series |
| `overseerr_get_person` | Get a person's biography and details with their combined movie and TV credits, newest first; at most `limit` (default 50) cast and crew rows each, with totals |
| `overseerr_list_requests` | List media requests with optional filtering and sorting; `includeCounts: true` adds counts by status |
| `overseerr_get_request` | Get one media request by id |
| `overseerr_create_request` | Request that a movie or TV show be added |
| `overseerr_update_request_status` | Approve or decline a pending media request |
| `overseerr_retry_request` | Retry a failed request to Sonarr or Radarr |
| `overseerr_delete_request` | **Destructive:** Permanently remove a media request |
| `overseerr_list_media` | List media items known to Overseerr with their availability status |
| `overseerr_delete_media` | **Destructive:** Remove a media item from Overseerr |
| `overseerr_list_users` | List Overseerr users |
| `overseerr_get_system_status` | Get Overseerr version and update status |
| `overseerr_list_radarr_servers` | List the Radarr servers Overseerr routes to, with each one's default root folder |
| `overseerr_get_radarr_profiles` | List quality profiles available on one of those Radarr servers |
| `overseerr_update_request` | Change a request's root folder, quality profile or target server |

### Transmission (4 tools)

| Tool | Purpose |
|------|---------|
| `transmission_list_torrents` | List torrents with status, progress, peers, errors and ratio; filters `hash`, `nameContains`, `stalled`, `errored`, `seeding`, `ratioAbove`; paginated (`limit` default 100, `offset`) |
| `transmission_get_torrent` | One torrent by hash (either case), with download directory, labels and each tracker's last announce result |
| `transmission_control_torrents` | Start, stop, verify or reannounce up to 50 torrents by hash. Deletes nothing |
| `transmission_remove_torrent` | **Destructive:** Remove one torrent. Previews and removes nothing without `confirm: true`; the files stay unless `deleteData: true` |

A Sonarr or Radarr queue item's `downloadId` is the torrent hash: pass it as `hash` to find out why a download is stalled (no peers, a tracker error, a full disk). `stalled` means unfinished, not paused, with no connected peer.

### Cross-product (2 tools)

| Tool | Purpose |
|------|---------|
| `servarr_trace_title` | Answer "where is X and what is stuck?" for one movie or series: the Overseerr request, the Radarr/Sonarr record, its history and queue, and Prowlarr indexer status, naming the first broken link. Needs Sonarr or Radarr. Read-only |
| `servarr_media_cleanup_report` | Rank movies and shows nobody has played in `unwatchedDays` (default 365) by size on disk, with the Radarr/Sonarr id and the tool that deletes them. Read-only |

`servarr_media_cleanup_report` reads Tautulli's libraries and play history and joins each Plex item to Radarr (movies) or Sonarr (shows): by TMDB or TVDB id when Plex's guid carries one (older Plex agents), else by title and year. Every row says how it matched in `matchedBy` (`tmdb`, `tvdb` or `title`); check the `title` ones before deleting. Plex items that match nothing, or whose title and year match more than one arr item, are listed under `unmatched` with a reason. All Plex copies of a title (a 4K library next to the main one) count as one, so a copy watched recently keeps the item off the list; a recently played copy that matches no single arr item holds back every arr item with the same title, whatever its year. Titles compare without case, accents, punctuation or a leading "The"/"A"/"An". Sizes are the arr's `sizeOnDisk`. The report deletes nothing: each row names `deleteWith` (`radarr_delete_movie` or `sonarr_delete_series`), which previews first and deletes files only with `confirmDeleteFiles: true`. Options: `minSizeGb`, `mediaType` (`movie`, `show`, `all`) and `limit` (default 50, at most 100, for both `items` and `unmatched`; the totals count everything).

`servarr_trace_title` takes exactly one of `title`, `tmdbId`, `tvdbId` or `overseerrRequestId`, plus an optional `mediaType` (`movie` or `tv`; with `tmdbId`, `tv` traces a show, and Overseerr maps it to a TVDB id). A `title` is only turned into an id, through Overseerr search when it is configured and the Radarr/Sonarr lookup otherwise; when it matches more than one title the result lists up to 10 `candidates` and stops. The trace runs these stages, each `{ stage, ok, detail }` with `ok: null` when the product is not configured, did not answer, or the stage was not needed:

| Stage | Fails when |
|---|---|
| `input` | The title matched nothing, or the request id does not exist |
| `request` | The newest Overseerr request is pending, declined (the trace stops), or failed while nothing is on disk |
| `record` | No Radarr movie / Sonarr series has the id (the trace stops), or it is unmonitored |
| `history` | The latest event is `downloadFailed`/`importFailed` |
| `queue` | An item is `importPending`, `importBlocked` or `failedPending`, or carries status messages |
| `indexers` | Nothing on disk, grabbed or queued, and Prowlarr has an indexer disabled (only checked then) |
| `history` | Nothing on disk, grabbed or queued, and the indexers are fine or Prowlarr is not configured (a movie or series not released yet passes) |

`firstBrokenLink` is the first stage with `ok: false`, or `null` when nothing failed (then the last stage says "available" or how far the download is). The record is found by id (`GET /movie?tmdbId=`, `GET /series?tvdbId=`), not by downloading the library. The history stage carries the latest 10 events as the same redacted summaries `*_get_history` returns; the queue stage carries up to 20 of the record's queue items, stuck ones first, with `downloadId` for `*_manual_import` and Transmission; its detail ends "+N more" when there are more, and "queue truncated at N rows" when the scan stopped at 2,000 queue rows. A scan that stopped there without finding any of the record's items leaves the queue stage `ok: null` ("not checked"), and the trace then does not conclude that nothing was grabbed or check the indexers. TV is traced at series level: `sonarr_get_wanted_missing` and `sonarr_list_episodes` name the missing episodes. Without Overseerr the request stage is skipped; without Prowlarr the indexer stage is. When Overseerr, Prowlarr, or the arr's history or queue call fails, that stage is `ok: null` with a detail like `Prowlarr unreachable: HTTP 401` (or `timeout`, `connection failed`), and the other stages still come back; only a failing Radarr/Sonarr record lookup, or the Overseerr call that resolves a `title` or `overseerrRequestId`, fails the whole call. A tool call the client cancels stops the trace and fails it rather than reading as unreachable. The request stage reports the newest request and names any older ones still pending, declined or failed. A request Overseerr marks failed passes when the title is on disk. A movie Radarr lists as `tba`/`announced`/`inCinemas` with `isAvailable: false` (below its minimum availability), and a series with no episode files that is `upcoming`, has no episodes (`totalEpisodeCount` 0), or has no `previousAiring` (no monitored episode has aired), are "not released yet" rather than "nothing grabbed". A `mediaType` that contradicts the type of the request given as `overseerrRequestId` is rejected.

### Organising a library

Several tools exist to audit and correct how a library is filed on disk.

`radarr_list_movies` and `sonarr_list_series` filter by `rootFolder`, `genre`, `titleContains` and monitored/file state, and return `genres` and `originalLanguage` in the summary. That makes it possible to answer questions like "which animation-genre films are filed under the live-action root" in a single call, instead of one lookup per title. `rootFolder` matches whole path segments: `/media/movies` selects that folder only, not `/media/movies-animation` or `/media/movies-anime`.

Radarr and Sonarr cannot page their library endpoints, so these two tools and the `find_duplicate_*` tools download the whole library and filter it in memory. To keep a paged or multi-filter exploration to one download, that download is reused for 30 s. Every write made through this server (adds, updates, bulk edits, deletes, file deletes, imports, and refresh, rescan and rename commands) discards it, so those changes show up on the next call. Changes made elsewhere (the arr UI, Overseerr, import lists, finished downloads) can take up to 30 s to appear. Pass `refresh: true` to download the library again.

To correct what you find, `radarr_update_movie` and `sonarr_update_series` accept a `rootFolderPath`, and `radarr_bulk_edit_movies` / `sonarr_bulk_edit_series` do the same for many items at once. Whenever `rootFolderPath` is given, all four require `moveFiles` and reject the call with an error before anything is sent if it is missing. Pass `moveFiles: true` to move the files on disk with the records. Pass `moveFiles: false` only if the files are already at the new root or you will move them yourself: it repoints the records and leaves the files where they are, so Radarr or Sonarr reports every affected item missing after its next rescan. Edits that don't change the root folder don't need `moveFiles`.

Radarr and Sonarr don't move the files inside the call: the bulk editor (and `*_update_*` with `moveFiles: true`) queues the move as a background command and returns at once. A file-moving call therefore returns `moveCommandId`, the queued move command, to poll with `radarr_get_command` / `sonarr_get_command` until it completes (`null` with a note when no move command was found). The two bulk editors accept at most 10 ids per call when `moveFiles` is true, so one failed background move (permissions, a full disk) leaves at most 10 records pointing at the new root while their files stay at the old one; a larger batch is rejected with an error before anything is sent. Send bigger sets as sequential batches of 10 or fewer, and let each batch's move complete before sending the next or retrying. Batches that don't move files (`moveFiles: false`, or edits to monitored state, quality profile or tags without a root-folder change) are not limited.

`radarr_list_unmapped_folders` and `sonarr_list_unmapped_folders` show folders present on disk that the application has no entry for; `radarr_import_folder` and `sonarr_import_folder` scan such a folder and import what they find. In every `importMode` they need `confirm: true`: without it they post no scan and return the candidates `*_manual_import` would list for the folder (`total`, at most 100 `candidates`, `confirmRequired: true`). That listing is an approximation: it matches each file on its own, while the scan matches by folder and applies the service's own import decisions, so the result can differ; use `*_manual_import` when you need file-by-file control. These tools send no download-client id, so treat `Auto` (the default) as `Move`. `Move` takes the files out of the source folder (and the service may remove the emptied folder), which breaks a torrent still seeding from it. `Copy` leaves the source but, like the other modes, can replace an existing library file the service counts as an upgrade. `radarr_get_rename_preview` and `sonarr_get_rename_preview` show the names a rename would produce before you run one, and the `find_duplicate_*` tools report titles present under more than one root folder.

Routing is decided upstream: `overseerr_list_radarr_servers` reports the `activeDirectory` each Radarr server defaults to, which is usually what determines where new requests land. Note that `overseerr_update_request` changes where a request will be sent — it does not move media that has already been downloaded. Use the Radarr or Sonarr tools for that.

**Stuck imports.** A grab can download and then sit in the queue because Sonarr or Radarr refuses to import it (`trackedDownloadStatus` `warning`, with the reason in `statusMessages`). `sonarr_manual_import` / `radarr_manual_import` with the row's `downloadId` (or a `folder`) list the files the arr found, what it matched each one to, and its rejection reasons, and change nothing. Called again with `confirm: true` and `files` (paths from that list), they queue one `ManualImport` command built from the arr's own candidates: a path not in the list or a file matched to no series/movie is refused, a rejected file is imported only with `overrideRejections: true` (what ticking it in the web UI's manual import does), and a file whose episode or movie already has one in the library (`replacesExistingFile`) only with `replaceExisting: true`. Stage one lists at most 100 candidates, with `total`. Pass `seriesId` / `movieId` when the arr could not match the files. `importMode` `auto` (default) lets the arr decide, `move` or `copy` force one. Poll the returned `commandId` with `*_get_command`.

**Safety note:** deleting files through `radarr_delete_movie` or `sonarr_delete_series` requires `confirmDeleteFiles: true`. Called without it, these tools return a description of what would be lost and delete nothing. `radarr_delete_movie_file` and `sonarr_delete_episode_file` likewise delete nothing without `confirm: true`; called without it, they return `{ wouldDelete: { id, relativePath, path, size, quality, … }, confirmRequired: true }`. The bulk editors deliberately do not expose file deletion at all. The library-wide searches `radarr_run_command` with `MissingMoviesSearch` and `sonarr_run_command` with `MissingEpisodeSearch` search, and may download, every missing monitored item at once, so they need `confirm: true`. Called without it, they return `{ wouldRun: { command, missingCount }, confirmRequired: true }` and start nothing. Searches for specific ids are not gated.

A confirm flag only guards against the model's own mistakes: a model can set both flags in one call. The real boundary is your MCP client's approval prompt. Every tool carries MCP annotations for that: `readOnlyHint: true` on tools that change nothing (lists, lookups, release and indexer searches), `destructiveHint: true` on tools that delete or rewrite records and paths (`delete_*`, `update_*`, `bulk_edit_*`, `grab_release`, `import_folder`), and both `false` on the rest (adds, `run_command`, `monitor_episodes`, Overseerr create and retry, `prowlarr_test_indexer`). Configure your client to auto-approve read-only tools at most.

## Prompts

The server also offers three MCP prompts for recurring chores. Claude Code lists them as slash commands (`/mcp__servarr__queue-triage`); Claude Desktop shows them in the attach menu. Each one renders a single message that names the exact tools to call.

| Prompt | Arguments | What it does | Offered when |
|---|---|---|---|
| `queue-triage` | none | Reads `*_get_queue`, then `*_get_history`, `*_get_blocklist` and `*_get_status` for stuck items, groups problems by cause and proposes fixes (`*_delete_queue_item`, `*_grab_release`, `*_manual_import`). It runs nothing that changes anything until you confirm. | Sonarr or Radarr is configured |
| `whats-on-this-week` | `days` (1-31, default 7) | Reads `sonarr_get_calendar` / `radarr_get_calendar` from today for `days` days and lists what is due by day, flagging unmonitored items. Read only. | Sonarr or Radarr is configured |
| `free-up-space` | none | Runs `servarr_media_cleanup_report`, shows the largest unwatched items, and deletes only the ones you pick, each through `radarr_delete_movie` / `sonarr_delete_series` after you approve its preview. | Tautulli and Sonarr or Radarr are configured |

Prompts are built from the tools the server registers, so they follow `SERVARR_MCP_TOOL_GROUPS`, `SERVARR_MCP_READ_ONLY` and the read-only token: a prompt names only tools that session has, and with no write tools it proposes fixes for you to make instead. The server offers no MCP resources.

### Server instructions

When a client connects, the server also sends MCP `instructions`: a few lines telling the model which product answers which kind of question. Sonarr and Radarr hold your library and calendars. Overseerr is TMDB discovery and requests, not the library. Downloads are in the queue tools and Transmission, and anything that changes something needs your confirmation. They are built from the same tool list as the prompts, so they name only tools that session has. Open WebUI adds them to the system prompt of every chat that uses the server; Claude clients pass them to the model too.

## Finding Your API Key

In each application's web UI:

1. Go to **Settings**
2. Click **General**
3. Scroll to the **API Key** field
4. Copy the entire string

This is a sensitive credential — treat it like a password. Do not commit it to version control or share it.

## Development

### Prerequisites

- Node.js 24 or later
- npm 10+

### Running Tests

```bash
npm test
```

All HTTP is mocked. `test/fixtures/<product>/` holds records generated from the upstream OpenAPI schemas (every declared field set, synthetic values); `test/fixtures/shapes.test.ts` fails when a summariser reads a field upstream doesn't declare. To refresh them after an upstream release, see the header of `scripts/fixtures/generate.mjs`.

### Linting, Formatting and Type Checking

```bash
npm run lint
npm run format:check   # npm run format rewrites src and test with Prettier
npm run typecheck
```

### Building

```bash
npm run build
```

This emits compiled JavaScript to `dist/index.js`.

### Smoke test

```bash
npm run build
npm run smoke
```

`npm run smoke` starts `dist/index.js` the way it ships and checks the exit codes (2 with no product configured, 2 for the HTTP transport without a token), `/healthz`, a 401 on `/mcp` without the token, an authenticated `tools/list` returning every tool, and a clean exit on SIGTERM. The arr URLs point at `127.0.0.1:9`, so nothing real is contacted. `node scripts/smoke.mjs docker <image>` runs the same checks against a container image; CI runs both. The expected tool count is in `scripts/smoke.mjs` (`EXPECTED_TOOLS`), next to the counts in `test/tools.test.ts`.

### Running Locally

First build the project, then run it:

```bash
npm run build
```

Then start the server with your configuration:

```bash
# Set up environment variables
export SONARR_URL=http://localhost:8989
export SONARR_API_KEY=your-key
# ... other env vars

node dist/index.js
```

## Mutation testing

[StrykerJS](https://stryker-mutator.io/) with the Vitest runner checks that the tests fail when the code changes. The config is `stryker.config.mjs`.

```bash
mkdir -p ~/.cache/mutation-tmp
TMPDIR=~/.cache/mutation-tmp npm run test:mutation
```

- **Scope:** all of `src/` except the entry point and the MCP server/transport glue (`src/index.ts`, `src/mcp/server.ts`, `src/mcp/transport.ts`). The list is in `stryker.config.mjs` and repeated in the workflow's `paths:` and diff step; change all three together.
- **Baseline:** 78.4% on 2026-12-05 (3,953 mutants: 3,096 killed, 5 timed out, 728 survived, 124 not covered; 108 static mutants ignored, no runtime errors; about 11 minutes locally with concurrency 2).
- **Static mutants** (module-level values such as the zod schemas) are skipped with `ignoreStatic: true`: each one reruns the whole suite. The score is a lower bound because of `ignoreStatic`; the tracked survivors are confirmed without it.
- **Threshold:** `thresholds.break` is 73 (baseline floor minus 5): the run fails below it. Raise it as the score improves; don't lower it to get a red run through.
- **Report:** `reports/mutation/index.html` (and `mutation.json`). Runs are incremental: `reports/mutation/stryker-incremental.json` lets the next local run retest only what changed. Delete it for a clean run.
- **CI:** `.github/workflows/mutation.yml` runs the full scope every Tuesday at 04:17 UTC (and on demand with `gh workflow run mutation.yml`) and uploads the `mutation-report` artifact. On pull requests it mutates only the changed files in scope and only reports; it never blocks a merge.
- **Equivalent mutants:** when a surviving mutant can't change behaviour, disable it on the line above with a reason, for example `// Stryker disable next-line EqualityOperator: the list is never empty here`. Don't disable a mutant just because no test catches it; add the test.
