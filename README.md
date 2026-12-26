# Keeper

![](img/main-ui.png)

Shamelessly vibecoded replacement for Google Keep.

Made because Keep has too many features I don't care about and no good functionality for exporting data.

Only intended for single-user use, i.e. me.

So no promises it will be of any value to you!

## Does it actually work?

Yeah. I have been running it in earnest and it's quite smooth (better than Google Keep for my workflows).

It runs quite fast (all local so no big achievement) but I have spent a fair bit of time and tokens on polish and not-insane code.

### Backups

See [Keeper backup and recovery](docs/backups.md) for scheduled encrypted backups, verification and restore instructions.

### Android

The [native Android companion](android/README.md) supports offline capture and editing, Firefox sharing, tag filters, Markdown checklists, pinning, archiving, TODOs and trash recovery. It syncs with a dedicated private listener on the Keeper server.

### Web app limitations

The web app needs a connection to its server to load and save notes. The installed app can show a retry screen when the server is unreachable. It doesn't keep an offline copy of the inbox or queue uploads.

### Installing the web app in Firefox on Android

Keep the server bound to loopback. Use a private HTTPS address such as [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) pointing to `http://127.0.0.1:3001` at the root of a dedicated origin. Limit access to your own devices. Keeper has no login of its own.

1. Open that HTTPS address in Firefox on your phone. Wait for the inbox to load, then use [Firefox's Install command](https://support.mozilla.org/en-US/kb/use-web-apps-firefox-android) to add Keeper to the home screen.
2. Open Keeper from the home screen. In **Take a note**, paste text or use the photo button to choose images. Add an optional caption and tap the up arrow to save. Keep the draft open until the upload finishes.
3. Open **In sight** from the sidebar for the same five slots as the desktop new tab page. You can also open a note and tap the eye.

The web app in Firefox for Android [doesn't support receiving shares via the system Share menu](https://web-platform-dx.github.io/web-features-explorer/features/app-share-targets/). Paste links into Keeper or choose images from inside the app.

## Features

The basic flow is just Google Keep, but with a much stronger focus on being a digital inbox/scrapbook.

Add notes quickly, sort and archive them automatically, export them to more durable storage easily.

- You can hit a button to automatically tag notes containing URLs via a regex. So all youtube.com links get a 'media' tag and archived.
- There's a filter specifically for notes with links, and for untagged notes.
- You can bulk-export arbitrary notes in a few seconds and delete them afterwards. Very little fuss.
- There is also an AI chatbot page. You can ask it to search your notes and manage them to a basic level. It asks permission before issuing deletes.

Load the `extension/` folder as an unpacked browser extension to capture notes, links and tabs without leaving the current page.

![](img/extension.png)

## Using Keeper in Vivaldi

In Settings → Tabs → New Tab Page, choose a custom URL and enter `http://127.0.0.1:3001/new-tab`. Leave address bar focus enabled. Keeper must be running.

Use the eye on an inbox card or in the note editor to keep a note in sight. The new tab page holds five notes, including pictures. Enter a thought there to save it straight to the inbox and keep it in sight.

New items leave In sight after seven days by default. Change the default for future items in **Settings → Notes**. Click the clock on the new tab page or in the note editor to renew for seven days, choose **Keep until removed**, or start a new timer. The × dismisses the note. Expiry, replacement and dismissal leave the note and its pin intact. Archiving or trashing a note removes it from sight.

The new tab page shows all five slots in one row. Scroll sideways on narrow screens. The inbox groups In sight notes below pins. A note that's also pinned appears once, with the pins.

Use **TODO** in the sidebar to add tasks, or give any note the TODO tag. On a new tab, click **+** beside TODO or type `todo: buy milk`. Tasks never expire or take up an In sight slot. Up to three appear at a time. The first two places prioritize overdue reminders and those due within 24 hours. The remaining places rotate every two hours.

Select a task to open its note. The clock hides it from new tabs until 9 AM tomorrow without moving its reminder. Checking it off archives the note and silences its reminder. Undo or unarchive to reopen it. Cleanup leaves open TODOs alone.

Paste an image into the new tab page, drop files on it or use the photo button. Add an optional caption and press Enter. Images submitted together share one slot. Keeper saves image files locally, including animated GIFs. Click a saved image to enlarge it.

When a copied image includes a still frame and a recognizable GIF link, Keeper uses the link so the animation plays. That depends on the original site staying available. For a local copy, drop the original GIF file onto the page. A still frame alone can't be animated.

Reload the unpacked Keeper extension after updating. Right-click a page, link, selection or image and choose **Keeper → Save with tag** followed by an existing tag. This saves a normal inbox note with the tag already applied. On a linked image it saves the image URL, or the link when the image has no web address of its own. The submenu refreshes every five minutes and whenever you open the extension popup.

Open the popup and start typing. Press **Ctrl+Enter** (⌘+Enter on Mac) to save. Enter alone adds a line. **Attach** includes the current web page's title and URL, with or without a note. Closing the popup keeps the draft and its original attachment for this browser session.

Choose existing tags, use **TODO** or type `todo:`, and optionally pin the note or keep it in sight. The eye shows how many of the five slots are in use. **Save tabs** saves each selected tab as a separate note and leaves the draft alone. **Undo** moves the new notes to Trash. The gear opens connection settings and recent errors.

The image context menu can keep an image in sight by linking to its source. Drop the picture file into Keeper if you want a local copy. When all five places are taken, dismiss a note on the new tab page before retrying an extension capture.

For address bar capture, add search engines in Settings → Search. Leave their suggestion URLs blank. Pick unused nicknames and try a harmless example first to confirm Vivaldi selects Keeper.

| Nickname | Search URL | Result |
| --- | --- | --- |
| `k` | `http://127.0.0.1:3001/share#text=%s` | Save to the inbox |
| `k!` (or `kp`) | `http://127.0.0.1:3001/share#pin=1&text=%s` | Save pinned |
| `kt` | `http://127.0.0.1:3001/share#todo=1&text=%s` | Save as a TODO |

Type the nickname, a space and the note, then press Enter. The tab opens Keeper’s inbox or TODO view after saving. These shortcuts use the existing share route and work independently of the extension.

## Running as a service

To run Keeper on startup as a systemd user service:

```bash
# Install the service file
mkdir -p ~/.config/systemd/user
cp keeper.service ~/.config/systemd/user/keeper.service

# Enable and start
systemctl --user daemon-reload
systemctl --user enable keeper
systemctl --user start keeper
```

The checked-in unit assumes this repo lives at `~/src/keeper` and that `npm` is available through the service `PATH`. If either differs, edit `WorkingDirectory`, `DATA_DIR`, or `PATH` in `~/.config/systemd/user/keeper.service`.

Keeper will be available at **http://localhost:3001**. The service builds the frontend on start and runs the API server.

Useful commands:

```bash
systemctl --user status keeper    # check status
systemctl --user restart keeper   # restart after code changes
journalctl --user -u keeper -f    # view logs
```

To ensure user services run on boot (even before login):

```bash
sudo loginctl enable-linger $USER
```

## Development

```bash
npm run dev        # starts both the API server and Vite dev server
npm run dev:vite   # Vite only (frontend)
npm run server     # API server only
npm run verify     # production build, lint and all tests
```

The API server uses port 3001, the same as the service. If the service is running, use `npm run dev:vite`. The dev UI then reads and edits your real notes.
Vite listens on every network interface so a phone can open the dev UI. Anyone on the same network can reach the notes through it while it runs.

`npm run verify` generates CSS types, then runs TypeScript, Vite, ESLint and Vitest in parallel.
It writes the production bundle to `.scratch/verify-dist` so the running service keeps serving its own assets.
After merging into local `main`, run `systemctl --user restart keeper.service` and check the inbox.
Startup runs `npm run build` and reuses the TypeScript and React compiler caches in `node_modules/.tmp`.
Vite still bundles the current revision on every restart.
