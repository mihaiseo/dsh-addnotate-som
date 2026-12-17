# dsh-addnotate-som

Annotate UI elements in a web app and deliver the notes to the DSH workspace they belong to.

## What it does

- Serves a floating **Annotate overlay** (`✎` button, `Alt+A`) from the DSH web server at `/dsh-addnotate-som/overlay.js`.
- Collects notes per workspace into `<workspace>/.dsh/annotations/queue.json`, and regenerates `ANNOTATIONS.md` on every write.
- Exposes an `annotations` agent tool (`list` / `update` / `delete`) so the agent reads the notes and marks each one `working` or `done` with a short resolution.
- Adds a system-prompt section so the agent checks the queue when the user says they sent a note.
- Adds an **Annotations** page in DSH Settings: it lists the workspaces, shows the notes for the selected one, changes status, writes a resolution and deletes a note. The page also carries the install guide, the current DSH address and the configured token.

## Using the overlay

Either paste one script tag into the app you are working on:

```html
<script src="http://127.0.0.1:3079/dsh-addnotate-som/overlay.js"
        data-workspace="/absolute/path/of/your/project" defer></script>
```

or install the Chrome extension from the repository and choose the DSH address, token (if set) and workspace in its popup.

The overlay lets you click an element, drag a region, or write a free note; each note captures the selector, component chain, computed styles and position.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `token` | empty | Shared secret for cross-origin API requests (`Authorization: Bearer …` or `x-annotate-token`). Same-origin DSH pages do not need it. Empty also allows extension requests. `DSH_ADDNOTATE_TOKEN` overrides it. |
| `dir` | `.dsh/annotations` | Where notes are stored inside each workspace. Must stay inside the workspace. |

## Limitations

- The notes are plain files in the workspace; there are no accounts, roles or database.
- The overlay only works on pages where it is loaded (script tag or Chrome extension). It does not inject itself into arbitrary pages by itself.
- A workspace must be registered in DSH or be the working directory of a live session (the tool resolves the session's own workspace, so agent use always works).
- The queue caps at 300 notes per workspace.
- The extension is distributed as an unpacked build / zip; publishing to the Chrome Web Store needs a developer account.
