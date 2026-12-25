# Research possible Agama extensions

Research the possibilities of extending the Agama installer.

## Generic requirements

- Framework and language independent (if possible)
- Minimal changes to the running Agama installer when injecting the extension
- Adding multiple extensions without conflicting each other should be possible

## Web UI extensions

- Adding a completely new configuration page
- Changing or extending existing pages

## REST API extension

- Adding a new end-point

## Web server

- Add static files

## Autoinstallation profile extension

- Add a new section (probably inside some "extensions" subsection)
- Extending the JSON schema so the new data can be validated as well
- Handle the new data in the backend

## Activation hooks

- Activate the new settings during configuration or installation
- Code should be possible to inject to several places:
  - When (re)starting Agama (to initialize defaults)
  - When a profile is loaded (to activate the extension settings)
  - Before starting the installation (before partitioning)
  - After partitiong
  - After installing packages
  - After configuring system
  - Before reboot/shut down
  - Some more places?

# Current possibilities

Based on the Agama sources at `f3df2d26d` (2026-12-07), compared with upstream master `4ef9c3b`
(2026-12-24), where nothing relevant for extensions has changed. Items marked ✔ were also tried on a
live system with Agama 26 (`26+0.27cf40837`, Tumbleweed). No installation was run for this
research, so the behaviour during the installation comes from the sources.

## Summary

Agama has no extension concept. The only official drop-in points are the products
(`products.d/*.yaml`), the licenses and the appearance stylesheets (`doc/theming_packaging.md`).
Everything else is a workaround.

| Requirement              | Today             | How                                                                               |
| ------------------------ | ----------------- | --------------------------------------------------------------------------------- |
| Static files             | Yes               | Put the files into `/usr/share/agama/web_ui/<id>/`                                |
| New page                 | Partly            | A separate page at `/<id>/`; not possible inside the Agama UI                     |
| Extending existing pages | Workaround        | Patch `index.html` to load a script, which changes the DOM                        |
| New REST end-point       | Workaround        | A gateway in front of Agama, or an own port                                       |
| New profile section      | **No**            | Rejected by the schema and by the parser; `questions.answers` can carry some data |
| Extending the schema     | **No**            | The schema file can be changed, but the parser still rejects the data             |
| Handling the new data    | Workaround        | An own daemon which watches the Agama API                                         |
| Activation hooks         | Partly            | Scripts in the profile for some places, non-blocking events for the rest          |
| Multiple extensions      | Only static files | All other ways modify something shared                                            |
| Framework independent    | Yes               | Static files, REST API, WebSocket and scripts do not depend on any framework      |

## Injecting an extension

| Way                          | When                                   | Notes                                                                                             |
| ---------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Package in the live image    | Build time                             | For own media                                                                                     |
| `inst.dud=<url>` with an RPM | Before Agama starts                    | **Best for existing media.** Can be repeated. RPM scriptlets do not run, ship the `*.wants/` link |
| `inst.script=<url>`          | Agama runs, before loading the profile | Can be repeated                                                                                   |
| `scripts.pre` in the profile | While the profile is being applied     | Too late to change how Agama starts, the script stays in the exported profile                     |

## Web server: static files

- The web server serves everything in `/usr/share/agama/web_ui`, including symlinks to other places.
  One directory per extension avoids conflicts. ✔
- The files are readable **without login**, do not put any secrets there.
- If a `.gz` file exists next to the original file then it is preferred, keep both in sync.
- Writing to the root file system uses RAM which is never freed. Put changing data into `/run` and
  link it.

## Web UI

- **New page:** a static page at `https://<host>/<id>/`. It uses the same origin, so the login cookie,
  REST API and WebSocket work. It cannot be a part of the Agama UI: the routes are fixed at build time
  (`web/src/router.tsx`) and an unknown route like `#/extensions/foo` displays "404 Not Found". ✔
- **Extending a page:** the UI only loads optional _stylesheets_ (`brand.css`, `<product>.css`). To
  run own code, a `<script>` tag needs to be added to `index.html` (and `index.html.gz`). The script
  can then add elements to the page.
  - It works with any framework and Agama's PatternFly styles apply to the added elements. An iframe
    with an own page works too. ✔
  - React removes the added elements when the user goes to another page, so the script has to watch
    the DOM and add them again. ✔
  - It depends on internal class names and on the page structure, which can change in any release.
  - Several extensions modify the same file.
- This is how the package selector works (`SPECIFICATION.md` §6.6 and §8.9).

## REST API

All routes are compiled in (`rust/agama-server/src/server/web.rs`), unknown ones return 404. The
options are:

1. **No end-point.** A daemon writes the results to static files and reads the input from the Agama
   config. The package selector does this. It is simple, but the data is public and there are no
   on-demand queries.
2. **Own HTTPS server on another port.** The browser asks to accept one more self-signed certificate
   for the new port, and the port has to be reachable.
3. **Gateway.** A systemd drop-in moves `agama-web-server` to another port, and a small proxy listens
   on port 443. It handles its own paths and forwards the rest, including the WebSocket, to Agama. ✔
   (tested on a spare port, without moving Agama)
   - To check the login, forward the cookie or the token to `GET /api/auth` (200 or 401).
   - Use paths below `/api/`. The login cookie has no `Path` attribute, so after a normal login the
     browser sends it only there.
   - Keep the original `Host` header, newer versions compare it with the WebSocket `Origin`.
   - Only one gateway can own the port, so several extensions would need to share it.

A daemon running as root can use the Agama API with the token from `/run/agama/token`.

## Autoinstallation profile

- An unknown section is rejected with error 400: "Additional properties are not allowed". ✔
- The schema is read from `/usr/share/agama/openapi/nightly/schemas/config.schema.json` for every
  request, so a changed file is used immediately, without a restart. The validation then passes, but
  loading the profile still fails with "unknown field", because the Rust `Config` struct uses
  `deny_unknown_fields`. ✔
- **Workaround: `questions.answers`.** The class of a question is not checked, so the profile can
  contain an answer to a question of the extension: ✔

  ```json
  {
    "questions": {
      "answers": [{ "class": "myext.settings", "answer": "ok", "value": "{\"level\": 3}" }]
    }
  }
  ```

  The extension sends the question with `POST /api/questions` and gets the value back immediately.
  Without an answer in the profile, the UI displays the question to the user, so it also works as a
  simple UI. The value is a plain string, there is no validation.

- **Lists are replaced, not merged.** This breaks extensions which add something to the config:
  - Loading a profile with `questions.answers`, `software.packages` or `files` drops the previous
    list.
  - `scripts` is replaced **as a whole**: adding an `init` script removes an already configured `post`
    script. ✔
  - An extension has to read the config, add its part and write it back. There is no protection
    against two extensions doing that at the same time.

## Activation hooks

The scripts block the installation until they finish, the events do not. An event only tells that
something has happened, Agama does not wait for the extension.

| Place                                  | Blocking script          | Event in `/api/ws`                    |
| -------------------------------------- | ------------------------ | ------------------------------------- |
| Agama (re)starts                       | systemd unit (see below) | –                                     |
| Profile loaded, any config change      | `scripts.pre`, only once | `TaskFinished` (`pre_scripts`, …)     |
| Before the installation (partitioning) | **none**                 | `StageChanged` (`installing`)         |
| After partitioning                     | `postPartitioning`       | `TaskFinished` (`storage_install`)    |
| After installing packages              | **none**                 | `TaskFinished` (`software_install`)   |
| After configuring the system           | `post`                   | too late, `/mnt` is already unmounted |
| Before reboot                          | systemd unit (see below) | `StageChanged` (`finished`)           |
| Installation failed                    | **none**                 | `StageChanged` (`failed`)             |
| First boot of the installed system     | `init`                   | –                                     |

- **Start:** a systemd unit with `After=agama-web-server.service` and
  `Before=agama-autoinstall.service` can set the defaults before the profile is loaded. Agama keeps the
  config only in memory, so add also `PartOf=agama-web-server.service` to set them again after a
  restart. (not tested)
- **Reboot:** Agama calls `shutdown`, so `ExecStop=` of a running unit is executed. The installed system
  is already unmounted at that point. (not tested)
- `scripts.pre` is not a real "config changed" hook: a script with the same name never runs again.
- The scripts are part of the user's config. They conflict (see above) and they are exported to the
  profile.
- A failed script asks the user whether to retry. Answering "No" continues the installation, a script
  cannot stop it.
- An extension cannot report an issue, so it cannot block the installation when its settings are
  wrong.

# Agama improvements to make extensions easier

The goal is a small, stable contract so an extension does not need to modify any Agama file. The parts
are ordered by priority. Part 1 is needed by the others, parts 2–6 do not depend on each other. The
code below is only a sketch, it has not been compiled.

| Part                           | Solves                                         | Size   |
| ------------------------------ | ---------------------------------------------- | ------ |
| 1. Manifest                    | Finding extensions, no conflicts               | Small  |
| 2. Web UI pages and slots      | Patching `index.html`, depending on the DOM    | Medium |
| 3. `extensions` config section | Profile data and validation                    | Small  |
| 4. Hooks                       | Missing blocking places, scripts in the config | Medium |
| 5. REST API proxy              | Gateway or another port, public data           | Medium |
| 6. Issues and events           | Blocking the installation, notifying the UI    | Small  |

## 1. Extension manifest

Each extension installs one file, `/usr/share/agama/extensions.d/<id>.json`, similar to `products.d`:

```json
{
  "id": "package-selector",
  "apiVersion": 1,
  "name": "Package selector",
  "web": "main.js",
  "schema": "/usr/share/agama-package-selector/config.schema.json",
  "socket": "/run/agama-package-selector/api.sock"
}
```

- All fields except the first three are optional.
- The `id` is used everywhere (URL, config section, hooks), so extensions cannot conflict.
- The static files belong to `web_ui/extensions/<id>/`. That already works.
- A new end-point `GET /api/extensions` returns the list. Read the directory for each request (as the
  schema is now), so extensions installed later by a script are found as well.

## 2. Web UI: pages and slots

After login the UI reads `/api/extensions` and loads the modules with a dynamic `import()`. A module
gets a plain DOM element and fills it, with any framework or without one:

```js
export default {
  page: { title: "Packages", mount },
  slots: { "overview.settings": { mount }, "software.sections": { mount } },
};

// "agama": { language, apiUrl, onEvent(callback), navigate(path) }
function mount(element, agama) {
  // render into the element, then return a cleanup function
  return () => {};
}
```

The Agama side is a new route `/extensions/:id/*`, which displays the page with the usual header and
breadcrumbs, and a component placed where extensions are allowed:

```tsx
const Mount = ({ extension, mount }) => {
  const ref = useRef(null);
  useEffect(() => {
    try {
      return mount(ref.current, agamaApi(extension));
    } catch (error) {
      console.error(`Extension ${extension.id} failed`, error);
    }
  }, [extension, mount]);
  return <div ref={ref} />;
};

const ExtensionSlot = ({ name }) =>
  useExtensions()
    .filter((e) => e.slots?.[name])
    .map((e) => <Mount key={e.id} extension={e} mount={e.slots[name].mount} />);
```

- React creates and removes the element, so the DOM watching is not needed.
- Changing the language already re-creates the whole UI, so the extensions are mounted again with the
  new language.
- Use `import(/* webpackIgnore: true */ url)`, otherwise webpack tries to bundle the module.
- Start with a few slots: the overview cards and the end of each configuration page. The slot names
  become a public API.
- _Changing_ existing parts of a page is intentionally not included, that cannot be a stable API.
  Propose a new slot instead.

**Rejected:** sharing Agama's React components (for example with webpack module federation). It is not
framework independent and each React update could break the extensions; upstream switched to React 19
just now (#4436).

## 3. `extensions` section in the config

```json
{ "extensions": { "package-selector": { "level": 3 } } }
```

- **Config:** a new field in `Config` (`rust/agama-utils/src/api/config.rs`). The existing `RawConfig`
  type already merges the way we need: changing one extension keeps the others.

  ```rust
  /// Configuration of the extensions, indexed by the extension ID.
  pub extensions: Option<RawConfig>,
  ```

- **Schema:** `ProfileValidator` inserts the schema of each extension at
  `/properties/extensions/properties/<id>` after reading the main schema. The CLI and the MCP server
  validate with the same code. Only the MCP tool which displays the schema loads the file on its own
  (`load_schema_json` in `rust/agama-mcp/src/tools.rs`).
- **Unknown extension:** accept the data and report an issue, which blocks the installation. Rejecting
  it would break profiles which install the extension with a pre-script, because the profile is
  validated before the script runs.

This fits the API compatibility policy: it is an additive change.

## 4. Hooks

Executables in `/usr/lib/agama/extensions/<id>/<hook>`, called in the order of the IDs. They get the
extension's config section on the standard input and the target directory in `$AGAMA_TARGET`.

| Hook                | Place in `rust/agama-manager/src/actions.rs`      | New place? |
| ------------------- | ------------------------------------------------- | ---------- |
| `config`            | After `pre_scripts`, before the software proposal | Yes        |
| `pre-install`       | Before `storage_install`                          | Yes        |
| `post-partitioning` | After the `postPartitioning` scripts              | No         |
| `post-packages`     | Between `software_install` and `configure`        | Yes        |
| `post-install`      | After the `post` scripts, before unmounting       | No         |
| `finish`            | `FinishAction`, before `shutdown`                 | Yes        |
| `failed`            | `finalize` task, when the installation failed     | Yes        |

- The start does not need a hook, a systemd unit is enough. `failed` is an addition to the original
  list, useful for saving logs or notifications.
- `ScriptsRunner` can be reused, it already handles logs, progress and retrying. It skips scripts which
  have already run, that has to be turned off for `config`.
- The `config` hook has to run for every config change, so it should be called only when the section of
  that extension has changed.
- `FinishAction` is also called with the `stop` method, which does nothing, and it can be called twice
  in an unattended installation. Run `finish` only when the system is really going down.
- A failed `pre-install` hook should be able to stop the installation, nothing has been changed on the
  disk yet.

**Related fix:** merge the script groups separately, so adding an `init` script does not remove the
`post` scripts. The current behaviour is checked by a unit test (`test_merge_files_config`), so it needs
to be discussed first.

## 5. REST API proxy

Forward `/api/extensions/<id>/api/*` to the unix socket from the manifest.

- Add the route to the authenticated API router (`MainServiceBuilder::add_service`), so the login check
  is done by Agama.
- The backend can be written in any language. It does not need any port, certificate or login code, and
  only root can access the socket.
- Remove the token (cookie and `Authorization`) from the forwarded request, a root daemon can read its
  own from `/run/agama/token`.
- Return 503 when the backend is not running.
- WebSocket can be left out at first, see the events below.

## 6. Issues and events

- `PUT /api/extensions/<id>/issues` sets the issues of the extension. Agama already refuses to start the
  installation when there is any issue, and the UI disables the Install button. It needs a new scope
  `extensions`. Agama stores the issues by scope, so the issues of all extensions have to be joined.
- `POST /api/extensions/<id>/events` sends an event with custom data to all WebSocket clients, so the
  backend can notify its UI. Older clients ignore unknown events.

## Security

- An extension runs as root and its web part acts as the logged in user. It is the same trust level as
  a driver update or a pre-script now, so this does not add a new risk.
- The static files stay public. Private data should go through the REST API proxy.

## What would change for the package selector

| Now                                                | With the improvements        |
| -------------------------------------------------- | ---------------------------- |
| Patches `index.html` and repairs it after updates  | Manifest (1)                 |
| Watches the DOM and depends on Agama's class names | Slots (2)                    |
| Separate page with a copy of the Agama header      | Page inside the Agama UI (2) |
| Data files readable without login                  | REST API proxy (5)           |
| Polls `status.json`                                | Events (6)                   |

Parts 1 and 2 help the most and they do not touch the installation process, so they are a good first
proposal for upstream.
