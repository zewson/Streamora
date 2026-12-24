# Streamora — movie discovery and playback on Cloudflare Workers

Responsive movie/TV discovery UI with a NetOut-style playback resolver. The whole app runs as
two Cloudflare Workers; no Node server or other host is needed.

## Project layout

| Path | What it is |
| --- | --- |
| `worker.js` | Main Worker: `/api/source`, `/api/proxy`, `/api/live`, `/api/health` + static assets |
| `wrangler.jsonc` | Config for the main Worker. Serves `public/` as static assets, sends `/api/*` to the Worker |
| `public/` | Static app files: `index.html`, `player.html`, `app.js`, `player.js`, `styles.css`, `_headers` |
| `popup-player.js` | Popup-blocking player wrapper Worker (loads `TARGET` in a sandboxed iframe) |
| `wrangler.popup.jsonc` | Config for the popup Worker. Target is `vars.TARGET` |

## Run locally

```bash
npx wrangler dev            # main Worker at http://localhost:8787
npx wrangler dev -c wrangler.popup.jsonc   # popup Worker
```

Or with npm scripts (after `npm install`): `npm run dev` and `npm run dev:popup`.

## Deploy

```bash
npx wrangler deploy                          # publish the main Worker
npx wrangler deploy -c wrangler.popup.jsonc  # publish the popup Worker
```

Wrangler needs Cloudflare credentials: `CLOUDFLARE_API_TOKEN` in the environment (or Freebuff
project secrets), or `npx wrangler login` once.

`npm run deploy` runs `scripts/deploy.sh`. It checks the JS files and confirms the root copies
match `public/`, then runs `wrangler deploy`.

### Sync across devices (optional)

The Sync button (cloud icon next to the avatar) needs a KV namespace on the main Worker:

1. Create one: `npx wrangler kv namespace create SYNC`
2. Add the returned id to `wrangler.jsonc`:

   ```jsonc
   "kv_namespaces": [{ "binding": "SYNC", "id": "<your namespace id>" }]
   ```

3. Deploy again.

Without this binding, `/api/sync` answers `503 Sync is not set up on this server yet.` and the
rest of the app works as before. The sync code is private: keep it long and do not share it. It is
hashed (SHA-256) before it is used as a storage key.

## Worker notes

- Static files come from `./public` through the `ASSETS` binding. Security headers
  (`CSP`, `nosniff`, `no-referrer`, `no-cache`) are in `public/_headers`.
- Caches (source probe results, live playlist) are in memory per Worker instance, not shared
  between isolates. The live playlist refreshes lazily on a request after 15 minutes.
- Workers have no background timer, so the live list updates on the next request after the TTL.
- Live channels on custom ports work for hosts that are not behind Cloudflare's proxy
  (compatibility date 2024-09-02 or later allows custom ports).
- Cloudflare's terms restrict using Workers to deliver video streams. Check the terms before
  public use.
- If playback says "No playable source" for every title, the Worker or its upstream source is
  failing. Check `/api/health` on the deployed Worker.

## Playback flow included

- Own HTML5 player (`<video>` + hls.js) with Netflix-style controls. No third-party player iframes.
  The player (`player.html` + `player.js`) runs in a sandboxed iframe: the sandbox allows scripts,
  same-origin calls to the parent page and presentation, and does NOT allow popups, top navigation,
  forms or modals. Player buttons, stream errors or scripts cannot open a popup tab.
- Sources are tried in this order: Orion → KissKH → HLS index. CDN, VIPStreams and BigBang were
  removed because their streams fail or expire within minutes.
- Live TV: the "Live TV" button next to the logo opens a channel grid from the playlist in
  `LIVE_PLAYLIST_URL` (`worker.js`, BDIX-IPTV m3u). Channels play in the same sandboxed own player
  through `/api/proxy?...&live=1`. Channels show in a wrapping vertical grid (3 per row on phones).
  `/api/live` caches the playlist for 15 minutes; the page checks `/api/live` every 5 minutes (and
  when you return to the tab) and re-renders when the list changed, so new channels appear without
  a reload. Channel groups use the genre select; search filters channels by name and group. A
  dedicated real-time channel search bar sits at the top of the channel grid on the Live TV page.
- `GET /api/source` resolves a title on one source and tests that the stream really plays
  (master playlist → variant playlist → first segment). Dead sources are skipped.
- `GET /api/proxy?url=...` fetches playlists and segments for the browser, rewrites HLS URLs,
  and adds CORS headers. The browser never hits CORS blocks. Query strings (for example
  `?api_key=` or `?cdn=`) are kept on child URLs.
- When every source fails, the player shows a clear message and a "Try another source" button.
  If the API does not answer, the player says so instead.
- `/api/proxy` streams media straight to the browser (playlists are the only buffered files), and
  source probes read at most a few KB/MB from large files.
- TV season and episode selectors are included.

## Popup-blocking player wrapper Worker

`popup-player.js` is a separate small Worker. It loads the target site in a sandboxed iframe
(no `allow-popups`, no `allow-top-navigation`), so the page inside cannot open popup tabs or
navigate the top page. The target is `vars.TARGET` in `wrangler.popup.jsonc`
(currently `https://play.jewsonpro.workers.dev`).

```bash
npx wrangler dev -c wrangler.popup.jsonc              # local
npx wrangler deploy -c wrangler.popup.jsonc           # deploy (needs Cloudflare credentials)
```

## Proxy safety

- `/api/proxy` only fetches HTTPS URLs on known source hosts (`ALLOWED_HOST_SUFFIXES` in
  `worker.js`) and hosts learned from a successful `/api/source` probe. Redirects are checked hop
  by hop.
- Live TV streams (`live=1`) may use HTTP and other ports, but only for public hostnames that come
  from the live playlist, a redirect or a playlist child. Private, loopback, link-local and IPv6
  literal hosts stay blocked.
- IP addresses, localhost, private/internal hostnames, custom ports and URLs with a user name or
  password are always blocked on the normal proxy.
- The proxy never returns HTML, JavaScript or XML, so it cannot serve phishing pages from this
  origin.
- The app blocks popup tabs and external links. The player iframe sandbox has no `allow-popups`
  and no `allow-top-navigation`, and `window.open` is also disabled in both documents. API text is
  escaped before it is put into HTML. Static pages send a Content-Security-Policy (`frame-src 'self'`)
  and `nosniff` headers.

## Other features

- Trending, movie, TV, and anime discovery
- Realtime search (results update while typing), genre/sort filters
- Infinite auto-load: new rows and pages load when you scroll down (no "Load more" button)
- Auto-refresh: while Home is open, the hero and rows update every 5 minutes (and when you return to
  the tab) without a page reload. Open detail and player views are not touched.
- Details overlay, watchlist stored locally
- Fullscreen Netflix-style player with auto-hiding top and bottom bars
- Responsive layout
- Player tries several embed sources, skips dead ones, and lets you switch source or move to the
  previous/next episode (#1 and #6)
- Continue Watching row; a TV title resumes its last season and episode (#2)
- Sync across devices through the Worker `/api/sync` route (#3)
- Installable PWA: manifest, icons and an offline app shell service worker (#4)
- Shareable deep links per title (`?id=...&type=movie|tv`) with a Share button (#5)
- Responsive poster images, smaller icons and a 10-minute API response cache (#7)
- "See all" button on each home row opens a full endless grid (#8)
- Download zip and test screenshots are ignored by git (`.gitignore`); rebuild the zip after changes

## Configuration

Only titles that exist in the free source indexes can play; many new or rare TMDB titles are not
in those indexes and will show the fail message. Source priority is `SOURCE_ORDER` in `player.js`;
allowed sources and the index root are in `worker.js` (`SOURCES`, `API_BASE`). Change them only to
endpoints you are authorized to use. The movie-data API proxy endpoints are third-party services
and may change independently.

The provider index and player endpoints are third-party services. Their uptime, CORS behavior,
embed permissions, regional availability, and terms are outside this project's control. A public
URL or repository does not itself grant rights to stream the underlying films or shows. Use these
integrations only where you have authorization for both the API/provider and the video content.
This project does not bypass DRM, paywalls, authentication, or provider access restrictions.
