# dsh-addnotate-som

Annotate UI elements in a web app and deliver the notes to the DeepSeek Harness workspace they belong to — with a floating **✎** overlay, a workspace-scoped collector, an `annotations` agent tool, and a Chrome extension for any page on any PC.

## What it does

- **Overlay.** Click an element (or drag a region, or write a free note); the note captures the selector, component chain, computed styles and position. Opens with `Alt+A`. The same overlay is served by the plugin at `/dsh-addnotate-som/overlay.js` and ships inside the Chrome extension.
- **Collector.** Notes go to `<workspace>/.dsh/annotations/queue.json`; `ANNOTATIONS.md` is regenerated on every write.
- **Agent tool.** `annotations` (`list` / `update` / `delete`) works in the current session workspace, so the agent reads the queue and can mark notes `working` / `done` with a short resolution. A system-prompt section tells the agent to check the queue when the user says they sent a note.
- **Chrome extension.** Injects the same overlay into any page, stores the DSH server URL, token and workspace, and sends with the extension's host permissions (no CORS setup).

## Install (plugin)

Requires DSH `>=0.1.7-rc.1 <0.3.0-0`.

```sh
dsh plugin --profile web add github:mihaiseo/dsh-addnotate-som#v1.0.0
```

Then restart DSH (or reload the profile) so the new loader row and the `annotations` tool are picked up. In a running Web GUI you can also check the row under **Plugins**.

The bundle inserts one row:

```yaml
- insert:
    - id: addnotate-som
      name: 'dsh-addnotate-som'
      config:
        token: ''
        dir: '.dsh/annotations'
```

## Configure the token

The notes API is open when `token` is empty: same-origin requests (the DSH page itself), `curl` from localhost and extension requests are accepted; other origins are rejected. A page on another origin (for example `https://vizzu.ro` calling `http://127.0.0.1:3079`) needs the token.

Set it in your profile's `cordis.patch.yml` (an id-targeted entry replaces the bundle row's config, so restate both keys):

```yaml
- id: addnotate-som
  config:
    token: "a-long-random-string"
    dir: .dsh/annotations
```

or export `DSH_ADDNOTATE_TOKEN` for the DSH process. With a token set, every API request must send `Authorization: Bearer <token>` or `x-annotate-token: <token>`.

## Use the overlay from your app

Add one script tag to the page you are working on:

```html
<script src="http://127.0.0.1:3079/dsh-addnotate-som/overlay.js"
        data-workspace="/absolute/path/of/your/project"
        data-token="a-long-random-string"
        defer></script>
```

- `data-workspace` is the absolute workspace path (or a workspace id) shown by `GET /dsh-addnotate-som/api/workspaces`. Omit it and the overlay shows the error with the list of known workspaces.
- `data-token` is only needed when the token is configured and the page is on another origin.
- `data-endpoint` overrides the notes URL; `data-prefix` changes the DOM ids if you load two overlays.

Leave the tag in only while you want the button; it is plain JavaScript, no build step.

## Use the Chrome extension

1. Download `dsh-addnotate-som-chrome-1.0.0.zip` from the [Releases](https://github.com/mihaiseo/dsh-addnotate-som/releases) page and unzip it.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and pick the unzipped folder (the one containing `manifest.json`).
3. Open the extension popup, set the **DSH server URL** (the URL where the DSH Web server is reachable from this PC, e.g. `http://127.0.0.1:3079`), the token if the plugin has one, click **Load** to pick a workspace from the list, tick **Show the annotate button on pages**, and **Save**.
4. Reload the page you want to annotate; the **✎** button appears bottom-right.

To build the zip yourself: `npm run extension:zip` (writes `dist/dsh-addnotate-som-chrome-<version>.zip`). The extension is loaded unpacked / from the zip; publishing it to the Chrome Web Store needs your own developer account.

## The `annotations` tool

| Action | Arguments | Result |
|---|---|---|
| `list` (default) | — | The queue for the current workspace (Markdown + counts) |
| `update` | `id`, `status` and/or `resolution` | Changes the note; the resolution shows next to it |
| `delete` | `id` | Removes the note |

The queue lives in `<workspace>/.dsh/annotations/queue.json` and caps at 300 notes per workspace. A workspace must be registered in DSH or be the working directory of a live session; the tool resolves the session's own workspace, so agent use always works.

## HTTP surface

All under `/dsh-addnotate-som`:

| Route | Method | Purpose |
|---|---|---|
| `/overlay.js` | GET | The overlay script (no auth) |
| `/api/workspaces` | GET | Registered workspaces and live session directories (auth) |
| `/api/notes` | GET / POST / PATCH / DELETE | List, create, update (status/resolution), delete (auth) |
| `/api/health` | GET | `{ ok, plugin, version }` |

Notes are selected with the `x-addnotate-workspace` header or `?workspace=<path|id>`.

## Development

```sh
npm test                # node:test — store, validation, rendering
npm run extension:build # regenerate extension/content.js + extension/overlay.js
npm run extension:zip   # also write dist/*.zip
```

`overlay/overlay.js` is the single source for both delivery paths; the extension's `content.js` is generated by `scripts/build-extension.mjs`.

## Limitations

- Notes are plain files in the workspace — no accounts, roles, or database.
- The overlay only runs on pages where it is loaded (script tag or extension). The extension reaches the DSH server from any PC only if that server is reachable from that PC (loopback `127.0.0.1` does not cross machines).
- Agent tool output is bounded by the store's limits (note text 2000 chars, queue 300 notes).
- The Chrome extension is not on the Chrome Web Store yet.
- The plugin registers no DSH Web UI panel; the overlay's own panel is where you manage notes, and the agent tool is where the agent does.
