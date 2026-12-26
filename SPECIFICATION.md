# Agama Package Selector – Specification

Status: **In implementation** (decisions D1–D16 in §16) · Date: 2026-12-21 · Milestones M0–M5a are done (§15). M6 added translations (§12a) and the Software page section (§8.9 item 10); its other two items were not needed.

**The REST API gateway (M7, D13–D16, 2026-12-25) is implemented**; the checks which need a boot with
`inst.dud=` and a complete installation are still open (§15).

A standalone web UI for selecting individual RPM packages to install with the
[Agama](https://github.com/agama-project/agama) installer. It is a static page served by the
Agama web server. It talks to the existing Agama REST API and WebSocket, so **the Agama API
stays as it is**. The package data comes from a REST API of its own, which a small gateway in
front of Agama adds below `/api/extensions/` (§6a). It must stay fast with the full openSUSE Tumbleweed repository set, which has
more than 53,000 packages.

---

## 1. Goals and non-goals

### Goals

- Browse, search and filter every package available in the repositories Agama has configured.
- Show package details: summary, description, version, architecture, repository, size, license,
  URL, and the patterns it belongs to.
- Add packages to or remove them from the user's package selection (`software.packages` in the
  Agama config), and show what Agama reports back: issues, conflicts, disk space.
- Show the complete set of packages that will be installed, dependencies included. The set is
  **exact** when Agama runs with `inst.solver_testcase=1`, which the DUD RPM turns on (D11), and
  otherwise **estimated** with a read-only zypper dry-run (§6.4).
- Stay responsive with 50k+ packages: search updates within 50 ms, scrolling at 60 fps.
- No changes to Agama itself. The tool is injected into a stock Agama live system.
- The package data needs the same login as the Agama API.
- A failure of the extension must not stop the installer (§6a.6).
- TypeScript everywhere, with PatternFly 6 and React 18 for the UI (the same versions the Agama
  web UI uses: `@patternfly/*` 6.7.0, React 18.3).

### Target products

- **openSUSE Tumbleweed** is the target for v1. It is tested on every release, and it is the
  only product the performance budgets (§9) are measured on.
- **Leap 16.1 and newer, SLE 16.1 and newer: best effort.** The design avoids anything
  Tumbleweed-specific where this costs little: no hard-coded repository aliases, an architecture
  filter for multi-arch repositories (§6.3), sanitised SCC repository URLs (§10), and product data
  read from `products.d` (§5.6). Problems there are fixed when reported, but they do not block a
  release.
- **Not supported:** Leap 16.0, SLE 16.0 and older. Leap 16.0 defaults to Node 22 (§2.8.2); its
  repository was measured in M0 only as a size reference.

### Non-goals

- Changing the Agama API. A possible upstream API is listed in §12 only as a long-term path.
- Package removal or taboo. Agama's config can only _add_ packages; see §11.
- Selecting a specific version, architecture or repository. Agama selects packages by name.
- Replacing the Agama web UI. This is an add-on page at `https://<host>/packages/`.

---

## 2. Findings about the target environment

Checked against the Agama sources (`sources/agama/`, commit `f3df2d26d`) and the test VM
(`agama-25+1639`, Tumbleweed 20261209 live image, 4 vCPU, 4 GB RAM).

### 2.1 HTTP server and static files

| Fact                                                                                                                                                                                                                                                                                                                            | Source / evidence                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Static files come from `/usr/share/agama/web_ui` through `tower_http::ServeDir` as the router **fallback**, so they **need no login**.                                                                                                                                                                                          | `rust/agama-server/src/web/service.rs` (`fallback_service(serve)`), `DEFAULT_WEB_UI_DIR` in `agama-web-server.rs` |
| `ServeDir` uses `.precompressed_gzip()`, so a `foo.json.gz` next to `foo.json` is served when the client accepts gzip. Other responses get on-the-fly brotli compression (`CompressionLayer::br`).                                                                                                                              | `service.rs`                                                                                                      |
| Every response gets `Cache-Control: no-store` unless a header is already set. **Browser HTTP caching cannot be used** for our files.                                                                                                                                                                                            | `SetResponseHeaderLayer::if_not_present(CACHE_CONTROL, "no-store")`                                               |
| `/usr/share/agama/web_ui` is writable on the live system (root `/dev/mapper/live-rw`). The root is a device-mapper snapshot whose copy-on-write store `/overlay` lives on tmpfs, so **every byte written there consumes RAM** (see the budget in §5).                                                                           | Checked on the VM (`dmsetup table live-rw`, `losetup -a`)                                                         |
| **Deleting files on the root frees no RAM.** The snapshot keeps every block that was ever written, and it does not support discard (`fstrim` fails). Rewriting files allocates new blocks, so the copy-on-write store keeps growing. Data that is rewritten often or meant to be freed must therefore **not** live on the root. | VM test below                                                                                                     |
| `/run` is a real tmpfs (779 MB, 20 % of the 3.9 GB RAM on the VM). Deleting a file there frees its RAM at once.                                                                                                                                                                                                                 | VM test below                                                                                                     |
| `ServeDir` **follows symlinks**: a symlink in `web_ui` pointing to `/run/...` was served.                                                                                                                                                                                                                                       | Checked on the VM (symlink removed afterwards)                                                                    |
| A systemd `RuntimeDirectory=` survives automatic restarts with `RuntimeDirectoryPreserve=restart`, and is removed when the unit stops, including a clean exit.                                                                                                                                                                  | Checked on the VM with a transient `systemd-run` unit                                                             |

RAM test on the VM (`free -m`, "shared" column; tmpfs and the copy-on-write store count there):

| Step                                                                                                                             | Shared RAM                                     |
| -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Write 200 MB to `/`                                                                                                              | 444 → 643 MB (+200)                            |
| Delete it, then `fstrim /`                                                                                                       | no change                                      |
| Write 200 MB to `/` again                                                                                                        | +127 MB more                                   |
| Write 200 MB to `/run`, then delete it                                                                                           | +200, then −200                                |
| The listening ports are `*:80` and `*:443`. HTTP to `localhost` is answered directly, with no redirect. `firewalld` is inactive. | `ss -tlnp`, `curl http://localhost/api/status` |

### 2.2 Authentication

- `POST /api/auth {"password": "..."}` returns `{"token": "..."}` and sets the cookie
  `agamaToken=<jwt>; HttpOnly; SameSite=Strict`. The cookie has no `Path` attribute, so the
  browser uses `/api` as the default path. A page on the same origin is therefore authenticated
  automatically once the user has logged in, either in the Agama UI or in our own login form.
- `GET /api/auth` returns 200 when authenticated and 401 (`application/problem+json`) otherwise.
- `Authorization: Bearer <token>` also works, and `/api/ws` accepts the cookie.
- **`/run/agama/token`** (mode `0400`, owner root) holds a valid API token for local root clients
  (the CLI uses it). A root daemon on the live system can call `http://localhost/api/...` with it.
  Checked on the VM.

### 2.3 Software API (API version 2, header `x-api-version: 2`, paths are under `/api/`)

| Endpoint                   | Relevant content                                                                                                                                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/config`          | `{"product":{"id":"Tumbleweed"},"software":{"patterns":{"add":[...]},"packages":["vim"], ...}}`                                                                                                                                                       |
| `PATCH /api/config`        | Body `{"update": <partial config>}`. **Objects are deep-merged and arrays are replaced whole.** Checked: patching `software.packages` keeps `software.patterns`. Allowed only in stage `configuring`.                                                 |
| `GET /api/extended_config` | Config with defaults filled in.                                                                                                                                                                                                                       |
| `GET /api/proposal`        | `software.usedSpace` (KiB) and `software.patterns` (`name → "user"\|"auto"\|"none"\|"removed"`). **There is no per-package state.**                                                                                                                   |
| `GET /api/system`          | `software.patterns[]` (name, category, summary, description, order, preselected, desktop) and `products[]`. **There is no package list and no repository list.**                                                                                      |
| `GET /api/issues`          | `[{scope, class, description, details?}]`. Software classes include `selectResolvable` (unknown package), `conflict`, `missingProduct`, `missingRegistration`, `loadSource`, `addRepo`, `removeRepo`.                                                 |
| `GET /api/status`          | `{stage, tasks, progresses}`.                                                                                                                                                                                                                         |
| `WS /api/ws`               | JSON events `{"type": ...}`: `StageChanged`, `ProgressChanged`, `ProgressFinished{scope}`, `IssuesChanged{scope}`, `SystemChanged{scope}`, `ConfigChanged{scope}`, `ProposalChanged{scope}`, `TaskAdded/TaskStarted/TaskFinished{task}`, `Question*`. |

`software.packages` is a list of **package names**. Agama selects each one with
`ResolvableSelected::User`. An unknown name produces a `selectResolvable` issue, but the config
is still accepted.

The event sequence after `PATCH /api/config` that changes `software.packages` was measured on
the VM:

```
  0 ms  PATCH sent; IssuesChanged{manager}; TaskAdded × 15 (questions … software_config, selinux_config)
 ~60 ms TaskStarted/Finished for questions, files, pre_scripts, security, …
 95 ms  PATCH returns 200 (applied asynchronously)
750 ms  TaskStarted{software_config}; ConfigChanged{software}
753 ms  ProgressChanged{software} steps 1..3 ("Updating the list of repositories",
        "Refreshing metadata …", "Calculating the software proposal")
1266 ms IssuesChanged{software}
1268 ms ProgressFinished{software}
1275 ms ProposalChanged{software}; SystemChanged{software}
1277 ms TaskFinished{software_config}
```

**Every config change re-runs the whole config pipeline**, including the storage proposal, and
takes about 1.3 s. The UI should therefore batch changes and apply them explicitly.

### 2.4 libzypp state on the live system

- Agama runs libzypp in-process (`agama-web-server`, thread `Zypp-main`) with the target root
  **`/run/agama/zypp`**. That directory is wiped and re-created on (re)initialisation
  (`initialize_target_dir()`: `remove_dir_all` + `create_dir_all`).
- **A repository refresh replaces `raw/<alias>/` as a whole.** libzypp downloads into a temporary
  sibling directory (`TmpDir::makeSibling(rawCachePath)`) and swaps it in with
  `filesystem::exchange()`, which renames the directories (`libzypp zypp/ng/repo/refresh.cc`,
  `RefreshContext::saveToRawCache()`). Inotify watches follow inodes, not paths, so a watch on
  `raw/<alias>/…` stays on the old directory and never sees the new files (§6.2).
- Repositories: `/run/agama/zypp/etc/zypp/repos.d/*.repo`. Aliases are `agama-0`, `agama-1`, …
  plus the user's extra repositories and, on SLE, the registration service repositories.
- Raw metadata (rpm-md): `/run/agama/zypp/var/cache/zypp/raw/<alias>/repodata/{repomd.xml, *-primary.xml.(zst|gz), *-susedata.xml.zst, …}`.
  Solv cache: `/run/agama/zypp/var/cache/zypp/solv/<alias>/solv`.
- Tumbleweed OSS `primary.xml.zst`: 17.5 MB compressed, **175.6 MB uncompressed, 52,961
  packages** (28,112 noarch and 24,849 x86_64). The non-oss repo and the update repo are small.
  All three repos together have **53,330 solvables**.
- Translated summaries and descriptions are in `susedata.<lang>.xml`. Only `susedata.xml` is
  downloaded on the VM. Tumbleweed has them for 14 languages, but they are sparse: the German one
  covers 2,667 of the 52.7k packages (1,169 with a description). The page therefore shows the
  repositories' English summaries in every language (§2.16).
- The product definitions are in `/usr/share/agama/products.d/*.yaml` (`base_product`,
  `mandatory_packages`, `optional_packages`, `mandatory_patterns`, …). They are **not** exposed
  through the API.

### 2.5 Measured parsing performance (VM, Node 26)

| Operation                                                               | Time                                        |
| ----------------------------------------------------------------------- | ------------------------------------------- |
| `zlib.zstdDecompressSync` of the OSS primary (17.5 MB → 175.6 MB)       | 0.44 s                                      |
| Regex-based extraction of 8 fields for 52,961 packages                  | 0.25 s                                      |
| Peak RSS with the whole buffer in memory                                | 615 MB (too much, so streaming is required) |
| Compact JSON of `[name, arch, ver, rel, summary, size, group, license]` | 7.56 MB, **1.49 MB gzipped**                |

### 2.6 zypper on the Agama root (read-only)

- A plain `zypper --root /run/agama/zypp …` fails with _"System management is locked by …
  agama-web-server"_.
- With **`ZYPP_READONLY_HACK=1`** in the environment, zypper skips the lock. This is the name
  libzypp and zypper read (`libzypp ZYppFactory.cc`, `zypper/src/Zypper.cc`). The hack also
  stops libzypp from importing keys and from cleaning the cache. Combined with `--no-refresh`,
  the repository solv files were left untouched (mtimes checked). The small `@System` cache can
  be rebuilt, though (§2.8.3).

| Command (`ZYPP_READONLY_HACK=1 zypper --root /run/agama/zypp -n --no-refresh -x …`) | Time       | Result                                                                                                                                         |
| ----------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `search -s -t package`                                                              | 1.07 s     | 53,330 solvables (name, edition, arch, repository; **no summary**)                                                                             |
| `info htop`                                                                         | 0.38 s     | Human-readable text inside an XML `<message>`                                                                                                  |
| `install --dry-run patterns-base-base pattern:selinux htop vim`                     | **0.45 s** | Full dependency closure: 315 packages with summary, plus `<install-summary download-size space-usage-installed …>`. **Nothing is downloaded.** |

A pure `--dry-run` skips package download; only the file-conflict check is skipped with a
warning (see libzypp `maintainer-docs/08-target-commit-and-rpm.md` §commit, step 7).

### 2.6a Exact solver result: `inst.solver_testcase=1`

- Boot options are read from `/run/agama/cmdline.d/agama.conf` (`agama-utils/src/kernel_cmdline.rs`).
  Appending a line there and restarting `agama.service` and `agama-web-server.service` has the
  same effect as the boot option, which allows testing without a reboot. Note that a restart
  resets the installer state and repeats the storage questions. Restarting only
  `agama-web-server.service` is enough for this option (§2.17).
- With `inst.solver_testcase=1`, Agama saves a libsolv testcase after the **final** solver run of
  every software proposal (`zypp_server.rs` → `run_solver(…, save_solver_testcase)`), in
  **`/run/agama/testcase/`**: `testcase.t`, `solver.result`, `<alias>.repo.gz`, `zypp-control.yaml`, ….
- **`solver.result` is Agama's exact transaction**, one line per package:
  `install <name>-<edition>.<arch>@<repo-alias>` (checked: 873 lines for Tumbleweed with the
  default patterns + `htop` + `vim`).
  - `testcase.t` contains the solver jobs, including `namespace:language(en_US)` and
    `namespace:modalias(...)`. Locale- and hardware-dependent packages are therefore covered,
    which a zypper dry-run cannot reproduce.
- Cost: **about 2.0 s per proposal** ("Solver testcase saved …, elapsed time: 2.02 s"; this
  roughly doubles the 1.3 s cycle of §2.3) and about 9.8 MB written to tmpfs each time
  (`agama-0.repo.gz` is 9.8 MB).

### 2.6b Certificate and WebSocket origin

- **The WebSocket checks `Origin`**: a handshake with a foreign `Origin` header is rejected, even
  with a valid cookie (checked with Node). Anything that forwards `/api/ws` (§3 B2) has to send
  the Agama origin. The build tested for §2.17 accepted a foreign origin; newer Agama versions
  compare `Origin` with `Host`, so a proxy must forward both unchanged.
- Port 80 answers remote clients with `308` to https (only `localhost` is served over plain HTTP).
- The Agama certificate (`/etc/agama.d/ssl/cert.pem`, self-signed with `CA:TRUE`) has SAN
  `DNS:agama, DNS:agama.local` only. Access by IP therefore always shows a certificate warning,
  and every extra HTTPS port shows one more.

### 2.7 Injection mechanisms

- **Pre-scripts** (`scripts.pre[]` in the config, given as `{name, content}` or `{name, url}`;
  the URL schemes are those of `agama-transfer`: http(s), ftp, tftp, `device:`, `usb:`, `label:`,
  `cd:`/`dvd:`/`hd:`, relative URLs).
  - They run as root, without chroot, in the `pre_scripts` task of **every** config apply, _before_
    the security/…/storage/software tasks. They **block the pipeline while they run**.
  - A script whose `/run/agama/scripts/pre/<name>.stdout` exists is **never run again**, so
    re-running something needs a new name.
  - A failing script (exit code ≠ 0) opens a **blocking "retry?" question** in the Agama UI.
  - The script stays in `GET /api/config`, so it ends up in any exported profile.
  - **Removing it from the config**, tested on the VM:

    | Request                                           | Result                                                                        |
    | ------------------------------------------------- | ----------------------------------------------------------------------------- |
    | `PATCH {"update":{"scripts":{"pre":[<others>]}}}` | ✓ the entry is removed and the other scripts are kept (the array is replaced) |
    | `PATCH {"update":{"scripts":{"pre":[]}}}`         | Leaves `"scripts":{"pre":[]}` in the config and the exported profile          |
    | `PATCH {"update":{"scripts":null}}`               | ✗ 400, schema validation (`null is not of type "object"`)                     |
    | `GET` → delete `scripts` → `PUT`                  | ✓ a clean config; `agama config show` no longer lists `scripts`               |

    In all cases the already-executed scripts are **not run again**, because their
    `/run/agama/scripts/pre/<name>.stdout` files remain.

  - `systemd-run --unit=X …` from a pre-script starts a detached service that keeps running
    (checked on the VM). The agama services run as root with `ProtectSystem=no` and
    `PrivateTmp=no`.
- **DUD** (`inst.dud=<url>` boot option, `live/live-root/usr/lib/dracut/modules.d/99agama-dud`):
  the files of an RPM are unpacked into the live root at boot. **RPM scriptlets do not run**, so a
  unit file has to be enabled by shipping the `*.wants/` symlink.
- **Runtimes available in the live image**:
  - `nodejs(engine)` is part of the official image (`live/src/agama-installer.kiwi`, "for openQA
    puppeteer tests") on aarch64, x86_64, ppc64le, s390x and riscv64, for the openSUSE,
    Leap 16.2 and SLE 16.2 profiles. The VM has Node v26.13.1, whose `zlib` has native zstd.
  - Python is **removed** by `config.sh` and must not be used.
  - `jq`, `zstd`, `curl` and `systemd-run` are available.

### 2.8 Milestone M0 findings (2026-12-20)

The spike code is in `spikes/m0/` (`gen-size.mjs`: a throw-away generator for the §5.3–5.5
formats, whole-buffer, not streaming). All VM changes were reverted afterwards.

#### 2.8.1 `ServeDir` serves `.gz` without the plain file

Tested with files on tmpfs, reached through a symlink in `web_ui` (`curl http://localhost/…`):

| Files present                  | `Accept-Encoding`                         | Result                                                              |
| ------------------------------ | ----------------------------------------- | ------------------------------------------------------------------- |
| `only.json.gz`                 | `gzip, deflate, br, zstd` (every browser) | **200**, `content-encoding: gzip`, `content-type: application/json` |
| `only.json.gz`                 | `br`, `identity`, or none                 | 404                                                                 |
| `both.json` + `both.json.gz`   | gzip                                      | 200, the `.gz`                                                      |
| `both.json` + `both.json.gz`   | not gzip                                  | 200, the plain file                                                 |
| `sub/x.json.gz` (subdirectory) | gzip                                      | 200, gzip                                                           |

- **The plain files are not needed.** Agama relies on this itself: its `web_ui` contains
  `index.js.LICENSE.txt.gz` without a plain copy.
- The `.gz` is sent as stored; the brotli layer does not compress it again.
- Tools that read the data must send `Accept-Encoding: gzip` (`curl --compressed`). Node's
  `fetch` and the browsers do that by default.

#### 2.8.2 Node and zstd on Leap 16 and SLE 16

The image installs `nodejs(engine)` for every product profile (`openSUSE`, `Leap_16.2`,
`SUSE_SLE_16.2`, `SUSE_SLE_NV_16.2`; `live/src/agama-installer.kiwi`). Which Node that resolves to
was checked in the public repositories (`repo/oss` primary):

| Distribution        | Packages providing `nodejs(engine)` (x86_64)               | Default (`nodejs-default`) |
| ------------------- | ---------------------------------------------------------- | -------------------------- |
| Tumbleweed (VM)     | Node 26.13.1 installed in the image                        | –                          |
| Leap 16.0           | `nodejs22` 22.15.1 … 22.23.5, `nodejs24` 24.13.0 … 24.22.3 | 22                         |
| Leap 16.1           | `nodejs24` 24.18.1 … 24.22.3                               | 24                         |
| Leap 16.2, SLE 16.x | not public; SLE 16.n shares its sources with Leap 16.n     | –                          |

- **Decision:** only Leap 16.1 and newer (and the matching SLE 16.1 and newer) are supported
  (§1, D3). Leap 16.0 is out of scope, so the minimum Node version is **24**, which every
  supported product ships (Leap 16.1: 24.18.1 and newer; Tumbleweed: 26).
- zstd has been part of Node's `zlib` since 22.15.0 and 23.8.0, so every supported Node has it.
  The `zstd -dc` fallback is therefore dropped. A build without zstd is still reported clearly
  by the startup check of §6.1. Whether the Leap 16.1 `nodejs24` binary really has it is checked
  in the best-effort Leap testing (§1); it was not run in M0.

#### 2.8.3 Installation-set timing for desktop-size selections

`ZYPP_READONLY_HACK=1 zypper --root /run/agama/zypp -n --no-refresh -x install --dry-run …`,
Tumbleweed, two runs each (identical results and times):

| Inputs                                                                                                     | Packages | Download | Installed | Time   |
| ---------------------------------------------------------------------------------------------------------- | -------- | -------- | --------- | ------ |
| `pattern:enhanced_base`                                                                                    | 599      | 277 MB   | 1.02 GB   | 0.43 s |
| + `pattern:gnome`                                                                                          | 1,778    | 1.28 GB  | 4.33 GB   | 0.51 s |
| `enhanced_base` + `kde` + `kde_plasma`                                                                     | 2,134    | 1.41 GB  | 4.52 GB   | 0.54 s |
| `enhanced_base` + `gnome` + `kde` + `kde_plasma` + `office` + `devel_basis` + `devel_C_C++` + `multimedia` | 2,714    | 2.04 GB  | 6.83 GB   | 0.62 s |

- The 2 s budget of §9 holds with a wide margin. The XML output is about 400 bytes per package
  (1.08 MB for 2,714 packages).
- **A conflict** exits with code 4 and prints, instead of the install list, a
  `<prompt>` whose `<description>` starts with `Problem:` and lists the problem and its
  solutions (for example `postfix` + `exim`: "… conflicts with 'exim' provided by …").
- **The `@System` cache:** the first zypper run of the M0 session rewrote
  `solv/@System/{solv,solv.idx,cookie}` (154 bytes for the empty target); later runs did not.
  zypper rebuilds this cache when its cookie does not match the target's rpm database. Agama
  initialises the same target (`Zypp::init_target("/run/agama/zypp")`), so the file is shared.
  The rewrite is atomic and produces the same content, but it is a write under
  `/run/agama/zypp`. That is one more reason for the quiet period of §6.2.

#### 2.8.4 SLE repository URLs (from the sources; no SLE registration was available)

- Registration (`agama-software/src/model/registration.rs`) gets a **service URL** from SCC or
  RMT. Agama reads the name of the credentials file from its `credentials` query parameter,
  writes `etc/zypp/credentials.d/<name>`, and adds the service to libzypp.
- Repositories of a service (`libzypp zypp/ng/repo/workflows/serviceswf.cc`):
  - the alias is **`<service>:<repo>`** (with a colon), and the `.repo` file has
    `service=<service>`;
  - the URL comes from the service's `repoindex.xml`, either as `url` or as `path`, which is
    appended to the service URL. A URL taken from the service keeps its query string,
    including `credentials=`;
  - credentials can be in the URL authority (`user:pass@`), in the query string
    (`credentials=<file>`; SCC repository URLs are also known to carry an access token as the
    query string, still to be confirmed), or in `credentials.d`.
- Consequences:
  - The sanitising rule of §10 (drop userinfo, query string and fragment) covers every form.
  - Aliases can contain `:`. They are used as directory names (`raw/<alias>`), never as URL
    paths, so they need no escaping. The page shows the repo `name`, not the alias.
  - The raw `baseurl` in a `.repo` file can contain repo variables (`$basearch`,
    `${releasever}`). They are shown as they are, not expanded.
- **To be checked on a registered SLE 16.1 system** during the best-effort Leap/SLE testing (§1).

#### 2.8.5 `solver.result` details (`inst.solver_testcase=1`)

- **Patterns and products are listed**, with the same `install` prefix (Tumbleweed default, 869
  lines): 7 × `install pattern:<name>-<edition>.<arch>@<alias>`, 1 ×
  `install product:openSUSE-20261218-0.x86_64@agama-0`, and 861 packages.
- **After a failed solve** (`software.packages: ["postfix", "exim"]`):
  - Agama raises the issue `{"scope":"software","class":"conflict"}`.
  - `solver.result` still contains the transaction **without the conflicting packages** (869
    `install` lines), followed by the problem lines:

    ```
    problem 7488ef5e info package postfix-3.11.8-1.2.x86_64 conflicts with exim provided by exim-4.98.2-4.7.x86_64
    problem 7488ef5e solution 007f3484 deljob install pkg postfix-3.11.8-1.2.x86_64@agama-0
    problem 7488ef5e solution 95baae95 deljob install pkg exim-4.98.2-4.7.x86_64@agama-0
    ```

  - `testcase.t` ends with `result transaction,problems solver.result`.
- **The testcase directory is not stable during a proposal** (`zypp-agama/src/lib.rs`,
  `run_solver`): a testcase is written after **every failed** solver run, even **without**
  `inst.solver_testcase=1`, and the directory is **deleted** after every successful run that does
  not save one. Agama runs the solver twice per proposal; the first run never saves on success.
  So, with the boot option, the directory disappears and comes back during each proposal; without
  it, a testcase appears only while the selection has a conflict.

#### 2.8.6 Size of one data generation

`gen-size.mjs`, gzip only (2.8.1), sizes of the `.gz` files:

| Data                                                     | Variants | Index   | Details (256 shards, avg / max) | Patterns | **Total**    | tmpfs (4 KiB pages) |
| -------------------------------------------------------- | -------- | ------- | ------------------------------- | -------- | ------------ | ------------------- |
| Tumbleweed, 3 repos (VM)                                 | 53,330   | 1.37 MB | 10.32 MB (40 / 53 KB)           | 0.04 MB  | **11.73 MB** | 12.23 MB            |
| Tumbleweed fixture (`sources/repodata/`)                 | 52,722   | 1.35 MB | 10.21 MB                        | 0.04 MB  | 11.59 MB     | 12.10 MB            |
| same, `--no-deps` (§5 fallback)                          | 52,722   | 1.35 MB | 6.35 MB                         | 0.04 MB  | 7.74 MB      | 8.27 MB             |
| Leap 16.0 OSS, all archs (not supported; size reference) | 149,761  | 1.74 MB | 10.70 MB                        | 0.03 MB  | 12.48 MB     | 13.01 MB            |
| Leap 16.0 OSS, x86_64 archs only (same)                  | –        | 1.17 MB | 8.26 MB                         | 0.03 MB  | 9.47 MB      | 9.98 MB             |
| Leap 16.1 OSS, all archs                                 | 96,448   | 1.38 MB | 9.35 MB                         | 0.03 MB  | 10.77 MB     | 11.30 MB            |
| Leap 16.1 OSS, x86_64 archs only                         | –        | 0.96 MB | 7.42 MB                         | 0.03 MB  | 8.41 MB      | 8.91 MB             |

- **The §5 budget holds easily:** two generations plus the one being written take about 37 MB
  for Tumbleweed. The 25 MB fallback is not reached by any of these repositories.
- **gzip level:** on the fixture, level 6 gives the same total size as level 9 (11.59 MB) and
  takes 0.74 s instead of 1.19 s; level 1 gives 13.20 MB in 0.48 s. Level 6 is used (§5).
- **Leap repositories contain all five architectures** (aarch64, ppc64le, s390x, x86_64,
  noarch) and several versions of a package. Filtering by architecture halves the plain size
  (Leap 16.0: 153 → 61 MB of JSON before compression) and the parse work; see §6.3. Leap 16.1
  has the same layout.
- **Streaming is mandatory, not only for RAM:** uncompressed primaries are 176 MB (Tumbleweed),
  414 MB (Leap 16.1) and 1,185 MB (Leap 16.0). The last one exceeds V8's maximum string length
  of 512 MB (`ERR_STRING_TOO_LONG`), and Leap 16.1 is not far from it. The spike had
  to slice the decompressed buffer per package. Peak RSS with whole buffers: 965 MB on the VM
  (Tumbleweed), 3.4 GB locally for Leap 16.0. Both are at or above the unit's `MemoryMax=1G`.
- **Time on the VM** (Tumbleweed, whole buffer, regex per field): parse 2.35 s + build 0.42 s +
  write 1.45 s = **4.2 s**, close to the 5 s budget of §6.3. The VM is about 2 × slower than the
  development machine. The real scanner has to avoid one regex per field (one pass per element),
  and it can gzip the shards in parallel (`zlib.gzip` runs on the libuv thread pool).

### 2.9 Milestone M1 findings (2026-12-20)

Measured with the daemon running as the §6.1 transient unit on the VM (Tumbleweed, 3 repos,
53,330 packages).

- **Reindex time:** 2.0–2.3 s (scan of the OSS primary 1.4 s, the rest is building and the
  parallel gzip). The fixture takes 1.3–1.4 s locally.
- **Memory:**

  | Setup                                                                              | Peak RSS of a reindex                     | RSS between reindexes             |
  | ---------------------------------------------------------------------------------- | ----------------------------------------- | --------------------------------- |
  | Default Node flags, details as strings (first draft)                               | 373 MB                                    | –                                 |
  | `--max-semi-space-size=4 --max-old-space-size=256`, details as Buffers, in-process | 247 → 274 → 319 MB over 3 reindexes       | 220–265 MB                        |
  | same + `MALLOC_ARENA_MAX=2 MALLOC_TRIM_THRESHOLD_=131072`, in-process              | plateau at 243 MB (loop), 276 MB (daemon) | 180–220 MB                        |
  | same, **reindex in a child process** (§6.1, final)                                 | 205–209 MB on every reindex               | daemon 92 MB RSS, 28 MB anonymous |

  The unit's cgroup `memory.peak` over the 6 reindexes of the final setup was 219 MB. Leap 16.1
  OSS peaks at 168 MB (locally), and a synthetic 158,166-variant root at 390 MB (locally,
  3.8 s), so memory grows with the number of variants, not with the size of the primary.

  After a forced GC the JS heap holds only about 6 MB. The rest is native memory that glibc keeps,
  so reducing `--max-old-space-size` to 128 MB changes nothing. This led to the child process.

- **Event flow:** after `PUT /api/config` with an extra repository, the daemon deferred the
  reindex while Agama was busy (`software_config` task, `software` progress). Agama stayed busy
  for as long as an "Unknown GPG key" question was open (more than a minute). The new
  generation was published 1.4 s after Agama went idle, and the previous one was kept. Removing
  the repository again published the next generation and pruned the oldest.
- **WebSocket:** the daemon's connection to `ws://localhost/api/ws` (Node's global `WebSocket`
  with the Bearer token) passes Agama's `Origin` check (§2.6b).
- **Crash restart:** after `kill -9` the unit restarts after 5 s. The data survives in the
  runtime directory, the restarted daemon recognises the current generation (§6.1) and indexes
  nothing. A `kill -9` during a reindex also ends the reindex child (the IPC channel closes)
  without leaving a temporary directory behind.
- **Serving:** `https://<vm>/packages/data/manifest.json` (and the generation files) are served
  through the `web_ui/packages/data` symlink as precompressed `.gz`, confirming §2.8.1 for
  symlinked directories.

### 2.10 Milestone M2 findings (2026-12-20)

Measured with the page deployed by `npm run deploy` and the daemon of M1, in the VM's own
Firefox 161 (headless, driven by `npm run e2e`), against `https://localhost` (Tumbleweed, 53,069
names, 53,330 variants).

- **Search latency** (page → worker → page, `aps-search` performance measures, 60–90 queries
  including one-letter and summary searches): p50 5 ms, **p95 6–8 ms**, maximum 16 ms. The
  §8.4 budget is 50 ms. The same engine on a synthetic 158k-row index in Node stays below 50 ms
  p95 (unit test).
- **Page load** (from the navigation start of a reload): first contentful paint 87–191 ms; index
  loaded and table interactive after 319–575 ms. Over a LAN the 1.4 MB index adds its transfer
  time.
- **Bundle:** 163 KB JavaScript and 90 KB CSS gzipped (the PatternFly base CSS is most of the
  CSS), plus a 3 KB worker and the PatternFly fonts (woff2, about 280 KB, not gzipped). Well
  below the §9 budget of 600 KB.
- **DOM:** about 30 table rows are rendered for the whole list, also when scrolled to the end.
- **Repository names:** Agama's `.repo` files have no `name`, so every repository is called
  `agama-<n>`. The page shows the shortened URL instead (`download.opensuse.org/tumbleweed/repo/oss`)
  when the name equals the alias.
- **Descriptions** in the primary are hard-wrapped; the page joins the lines of each paragraph.
- **Theme:** Agama's `brand.css` references `/fonts/SUSE-VariableFont_wght.ttf`, which Agama
  serves; Firefox logs an aborted download (`NS_BINDING_ABORTED`) only when a navigation cancels
  it, which the browser checks ignore.
- **Browser automation:** Playwright cannot drive a stock Firefox build (it needs its patched
  one), and the development container has no browser. The checks therefore use `puppeteer-core`
  with WebDriver BiDi and the Firefox that ships on the Agama live image, run on the VM itself
  (§14).

### 2.11 Milestone M3 findings (2026-12-20)

Measured with `npm run e2e -- --host <vm> select-apply` (§14) on the same VM.

- **Apply round trip** (click on Apply → "Selection applied"; it includes `GET /api/status`,
  `GET /api/config`, the `PATCH` and the wait for `TaskFinished{software_config}`): 870 ms for an
  addition, 440 ms for two removals. No reindex is needed: changing `software.packages` does not
  touch the repositories.
- **Unknown names:** Agama accepts any string in `software.packages` (HTTP 200) and reports it as
  a software issue `{"class":"selectResolvable","description":"Could not select package 'x' for
installation","details":"Failed to find package with name 'x'"}`. The page shows its own
  warning ("N selected packages are not available", with a "Manage my selection" link) and hides
  `selectResolvable` issues while that warning is shown, so the same problem is not reported
  twice (§8.6).
- **Restoring a config** in tests: `PATCH` with the original `software.packages` leaves an empty
  `"software": {"packages": []}` behind when there was none. The checks therefore save the whole
  `GET /api/config` and restore it with `PUT /api/config`.
- **Extra repository** (`extra-repo`, devel:tools with 1,733 packages): the daemon published the
  new generation 7–10 s after the `PATCH` (it notices the change after Agama's quiet period; the
  reindex itself takes 2.4 s). The page at first showed it only after 30 s: Agama's last event
  came before the daemon noticed the change, so `status.json` still said `ready` and only the
  safety poll found the new generation. With the 1 s follow-up polling after software events
  (§8.7) the toast appears 0.4 s after the publish. Removing the repository again re-publishes
  the previous generation from the kept files ("reused").
- **PatternFly:** the `Modal` header has its own "Close" button, so the footer buttons are called
  "Cancel" and "Done". Table cell widths need the `width` prop of `Th`; plain CSS widths are
  overridden by PatternFly's cell variables.

### 2.12 Release on a real installation (2026-12-20)

Measured with `npm run e2e -- --host <vm> install-release` (§14) on the VM. For Agama to accept
`POST /api/action "install"` (otherwise 422 with the pending issues), the config needed a root
password and a storage section that reuses the disk:
`{"root":{"password":"…"},"storage":{"drives":[{"search":"/dev/sda","partitions":[{"search":"*","delete":true},{"generate":"default"}]}]}}`.

- After `POST /api/action "install"` (200): `/run/agama-package-selector` was gone after
  **110 ms** and the unit was inactive after **117 ms** (budget 5 s). The page showed the
  installation notice after 228 ms, with "1 change that was not applied has been discarded.",
  and no table. `GET /packages/data/status.json` returned 404. A reload kept the notice without
  the draft message, and there were no console errors.
- **Memory:** the data was 11.7 MiB. No process kept a deleted data file open, so tmpfs freed
  the pages. The system-wide `free -m` "shared" value is no usable gate at this moment, though:
  it dropped by 6 MiB within a second and by 58 MiB a minute later, because the installer itself
  writes to tmpfs and adds swap (3.9 → 5.9 GiB) as it starts. The check therefore asserts that
  no process holds a deleted data file and prints "shared" and the `/run` usage for information.
- **Second run** (after a reboot, with the corrected check): data gone after 131 ms, unit inactive
  after 137 ms, notice after 255 ms, no held files, no console errors. The data was 23.5 MiB this
  time (the current generation plus the kept previous one, after the `extra-repo` check), and the
  `/run` usage dropped by 24 MiB, exactly the data size ("shared" dropped by 15 MiB).

### 2.13 Milestone M4 findings (2026-12-20)

Measured with `npm run e2e -- --host <vm> install-set` (§14) on the same VM, Tumbleweed default
selection, in both modes. Exact mode was switched on without a reboot (below).

- **Switching modes without a reboot:** append `inst.solver_testcase=1` to
  `/run/agama/cmdline.d/agama.conf` (or remove it), then
  `systemctl restart agama.service agama-web-server.service`. The restart resets Agama's config,
  so the product has to be selected again (`PUT /api/config {"product":{"id":"Tumbleweed"}}`).
  The daemon follows through its WebSocket reconnect: "waiting for repositories", reindex, then
  the installation set.
- **`solver.result` is written before the proposal ends.** The final file appears about 6 ms
  _before_ `ProposalChanged{software}` and `TaskFinished{software_config}`, not 2 s after the
  solver run as assumed in M0. With the boot option, `software_config` takes about 1.9 s. So the
  daemon needs no stability wait: when `TaskFinished` arrives, the file is complete. A file is
  taken as the result of the current proposal if its mtime is at most 1 s older than the
  proposal's `TaskStarted{software_config}` (§6.4.0).
- **Exact mode:** parsing and publishing take **2 ms** (877 packages, 7 patterns, 1 product;
  9 KiB gzipped). The page shows the new set **306–372 ms** after `TaskFinished` (budget 1 s,
  three runs of 4 selections each). Most of that time is the page's 250 ms status polling (§8.7)
  and loading the estimate file.
- **zypper mode:** one dry-run takes 0.55–1.0 s. The page shows the new set **608–1371 ms**
  after `TaskFinished` (budget 3 s, five runs of 4–5 selections each). Each round runs zypper
  once: the check cycles through more selections than the two kept estimates (§6.4), so none is
  reused. The occasional 1.3 s rounds were not investigated further; they stay well within the
  budget.
- **Unknown names:** `zypper install` with a name it cannot find exits with **104**, prints
  `<message type="error">No provider of 'x' found.</message>`, and lists **nothing** to install.
  The daemon reruns zypper without those names (at most 3 reruns) and lists them in
  `inputs.skippedUnknown`. This replaces the planned check against the index: it also covers
  capabilities (`/usr/bin/foo`, `perl(Foo)`) that are not package names.
- **How far off the estimate is.** With the default selection, a plain `zypper install` of
  Agama's inputs lists **657 packages**; Agama's exact set has **877** ("−25 % vs Agama" for the
  used space). Every one of the 657 is in the exact set. The missing packages fall into two
  groups:
  - **Hardware and file system supplements** (`virtualbox-guest-tools` with its GTK/X/Mesa
    stack, `open-vm-tools`, `fuse3`, …). Agama solves in "install new recommends" mode
    (`setIgnoreAlreadyRecommended(false)` in `zypp-agama` `run_solver`), so libsolv also honours
    supplements on the system itself: `modalias(…)`, `filesystem(…)`, `locale(…)`. zypper forces
    the opposite for `install`, has no option to change it, and `zypper inr` accepts no package
    names. `zypper shell` does not help either: it resets all selections after every `install`
    command. The image has no other solver front end (no `testsolv`, no bindings).
  - **Storage and boot loader** packages that Agama's other services add internally and do not
    expose through the API: `btrfsprogs`, `snapper`, `sdbootutil`, `systemd-boot`,
    `efibootmgr`, `tpm2.0-tools` and their dependencies (about 40 packages).
- **Closing the first gap.** `zypper inr --dry-run --no-recommends` on the empty target (0.41 s)
  lists what the system's hardware, file systems and languages supplement, with dependencies
  (114 packages):
  - Passing all inr-only packages to the install run conflicts (exit 4): they include
    alternatives that inr chose separately (`busybox`, the SLE and Aeon `systemd-presets`).
    A plain union of both results reached 830 of 871 packages but had 11 such wrong packages.
  - Passing only the packages whose **own** supplements are a system namespace (7 on the VM:
    `fuse3`, `open-vm-tools`, `patterns-glibc-hwcaps-x86_64_v3`, `sg3_utils`, `util-linux`,
    `virtualbox-guest-tools`, `virtualbox-kmp-default`) gives **836 packages, all in the exact
    set, none wrong**, in one install run (0.58 s); the install run picks their dependencies and
    the second-order supplements consistently. Their installed size is 9 % below Agama's
    `usedSpace`.
  - The inr result depends only on the machine and the repositories, so it is computed once per
    generation (0.6–1.4 s) and adds nothing to later estimates (§6.4.1).
- **Memory:** the daemon's `RssAnon` went 35 → 41.8 → 41.2 → 38.0 MB over 30 zypper rounds (no
  growth), and was **39 MB** 75 s after the last one, close to the 40 MB budget of §9 (M1 measured
  28 MB without estimates). The unit's `memory.peak` was 195 MB, below the reindex budget
  (the zypper child is part of the unit).
- **Default selection labels:** patterns that are in the installation set but not in
  `proposal.software.patterns` (for example patterns pulled in by other patterns) are also shown
  as selected in the pattern filter (§8.5).

### 2.14 Milestone M5 findings (2026-12-21)

Checked on the same VM with a release built by `npm run release -- --base-url
http://localhost:8080/` and served to the VM through an SSH reverse tunnel. The development
container cannot accept connections from the LAN (rootless podman), so the files were not served
from a separate LAN host.

- **Profile snippet** (`agama config load http://localhost:8080/profile-snippet.json`, after
  removing every installed file): the command returned after 1.66 s, and the entry was gone from
  the config 2.2 s after the start. `bootstrap.sh` printed the URL of the page, stderr only had
  `systemd-run`'s "Running as unit" line, and the config showed the user's own settings
  unchanged. The inline variant (`profile-snippet-inline.json`) works the same way. All browser
  checks (smoke, select-apply, search-bench, install-set) passed on the bootstrapped system.
- **`agama config load` replaces arrays:** it sends a `PATCH`, so the snippet replaces an
  existing `scripts.pre` list. Profiles with their own pre-scripts have to merge the entry
  (README, `deploy/LOCAL-HOSTING.md`).
- **No `ConfigChanged` for files:** in Agama's sources only the network and software services
  send `ConfigChanged`. Every config apply, however, runs the `pre_scripts` task, so the daemon
  checks for the bootstrap entry after `TaskFinished{pre_scripts}` (§6.7).
- **DUD RPM:** the steps of `agama-dud-apply.sh` (`agama download`, `file` → "RPM v3.0 bin
  noarch", `rpm2cpio | cpio`, `cp -a` into the root) followed by `systemctl daemon-reload`
  give a unit with `WantedBy=multi-user.target` from the shipped `.wants/` symlink;
  `systemctl list-dependencies multi-user.target` lists it, so it starts at boot.
  `systemctl is-enabled` still says `disabled`, because it only looks at links in `/etc`. The
  unit started and published the data. The VM's `rpm` accepts the package (`rpm -K`, and
  `rpm -i --test` with the `nodejs >= 24` dependency).
- **Real boot and first release (2026-12-21):** a real boot of the VM with `inst.dud=` works,
  and the first run of the release workflow succeeded: it published the GitHub release and
  the GitHub Pages URLs.
- **Clock skew:** the VM's clock was 9 hours behind (not synchronised), so `tar` warned about
  every file "in the future". `bootstrap.sh` extracts with `--touch`.
- **Startup at boot:** the static unit can start before Agama's API is up. The daemon's backoff
  while it waits for the API is now at most 5 s instead of 30 s (§6.1).

### 2.15 Milestone M5a findings (2026-12-21)

Checked on the VM (agama-web-ui 25+1637.4ef7dce2c, booted with the M5 DUD RPM and
`inst.solver_testcase=1`) after `npm run deploy`, whose daemon patched Agama's untouched
`index.html`.

- **Anchors:** the rendered overview still matches §8.9: `div.installation-settings-summary`
  with six `.agm-summary` cards (Registration renders nothing on Tumbleweed), the Software card
  found by `h3 a[href="#/software"]`, `.agm-summary__body`, and the icons with the `agm-icon-md`
  class. A card with issues has the `warning` icon with
  `pf-v6-u-text-color-status-warning`. The rendered grid is the unit-test fixture
  (`packages/ui-extension/test/fixtures/overview.html`).
- **`GET /api/auth` answers 200 with an empty body** (`content-length: 0`). The first version of
  the card parsed the body as JSON, treated the error as "Agama unreachable" and never loaded;
  the requests now check the status first. The unit tests' mock answers the same way.
- **Patch:** the daemon added the tag at startup; `index.html` grew from 1172 to 1257 bytes and
  `index.html.gz` from 578 to 618 bytes, and `ServeDir` serves `packages/ui-extension.js`
  (200, `text/javascript`).
- **Timing (`e2e ui-extension`):** the card appears 4–109 ms after the overview grid. A `PATCH`
  of `software.packages` is shown after 1.05–1.19 s (Agama's config apply, then the 300 ms
  debounce); a new installation set 218–259 ms after the daemon published it (the fast
  `status.json` poll).
- **Size:** `ui-extension.js` is 10.3 KB, 4.2 KB gzipped (limit 10 KB, checked by its build).
- **Unknown names** come from Agama's `selectResolvable` issues (§2.10) instead of the package
  index, which would be a 3 MB download for the overview page.
- **Fresh boot:** a boot of the VM with `inst.dud=` pointing to a build that contains the card
  passes `e2e ui-extension`: the daemon started from the DUD unit patches `index.html` before the
  first page load.
- The `install-set` check failed when the VM's config already had its first selection (`mc`):
  the `PATCH` changed nothing, so the summary never changed. It now starts with a selection that
  differs from the current config.

### 2.16 Milestone M6 findings (2026-12-21)

Checked on the VM (agama-web-ui 25+1637.4ef7dce2c) with a temporary German catalog that was
not committed.

- **Agama's UI language** is `l10n.locale` of `GET /api/system` (for example `de_DE.UTF-8`). The
  request needs a login and returns about 82 KB. `<html lang>`, which Agama sets, has no region,
  so it cannot tell `zh_CN` from `zh_TW`. `l10n.locale` of `/api/extended_config` is the
  _installed system's_ locale, not the UI language. Agama switches the language with
  `POST /api/action {"configureL10n": {"locale": …}}`, which sends `SystemChanged{scope: "l10n"}`.
  Agama's languages are ca, de, en, es, fr, id, it, ja, ka, pt-BR, ru, sv, uk, zh-CN and zh-TW.
- **A language change re-probes software and storage.** Agama shows its progress screen
  instead of the overview, and `GET /api/system` takes 1.6–2.3 s meanwhile. The card shows the
  new language 3.5–4.4 s after the action; the package selector page takes 0.06–0.3 s. The page
  is re-mounted, so it loads its index again.
- **Background tabs:** the card closes its WebSocket while the tab is hidden (§8.9 item 6), so it
  misses the event there. It reads the language again when the tab becomes visible, and the
  check brings each tab to the front first.
- **Package summaries stay English** (§2.4): `susedata.<lang>` covers too few packages, and with
  an English UI libzypp only downloads `susedata.xml`. Showing a translated summary for 5 % of
  the packages would mix the languages in the table.
- **Card size with bundled translations:** the first version bundled the card's 16 strings of
  every `po/*.po` file into `ui-extension.js`. With strings of the same length taken from
  Agama's catalogs for its 14 languages, it grew to 11.3 KB gzipped, over the 10 KB limit. The
  catalogs are now separate modules imported on demand (§12a): the script was 5.8 KB (6.1 KB with
  14 entries in its file map), and one catalog is about 1.2 KB.
- **The section with PatternFly React** (D9): the script grows from 5.9 KB to 65 KB gzipped
  (217 KB raw). React DOM takes 127 KB raw, PatternFly about 55 KB (its class-name objects,
  and Checkbox and Radio, which `Card` imports for selectable cards), React and its scheduler
  11 KB. A version that wrote the same markup as JSX turned directly into DOM elements stayed at
  5.9 KB, but repeated PatternFly's structure by hand.
- **The Software page** (`#/software`, as rendered on the VM, `test/fixtures/software.html`): a
  `pf-v6-l-grid` with one `pf-v6-l-grid__item pf-m-6-col-on-lg` per section (Desktops,
  Additional patterns). Each section is a compact `pf-v6-c-card`, and "Additional patterns" links
  to `#/software/patterns/select` from its footer or its empty state. While a proposal is
  computed, Agama replaces the grid with a progress screen; when it comes back, the observer
  inserts the section again.
- **Checks:** `e2e ui-extension` passes with the Software page steps (§14), and a scripted check
  switches Agama to German and back with the overview, the Software page and the package
  selector open. The card, the section and the page all follow the change, with no console
  errors.

### 2.17 REST API gateway findings (2026-12-25)

Checked on the VM (Agama `26+0.27cf40837`, Tumbleweed) with a throw-away gateway (Node's `http` and
`https` modules, about 40 lines): first on spare ports, then **on the real ports 80 and 443** after a
restart of Agama's web server from a pre-script. Not tested yet: a boot with `inst.dud=` and a
complete installation. The findings with the final code are in §2.18.

**Sharing the ports with Agama**

- `agama-web-server --address` takes a comma-separated list of alternatives and uses the first address
  it can bind (`find_listener()` in `agama-web-server.rs`). Its unit passes `::1:80,127.0.0.1:80` with
  `inst.remote=0` and `:::80,0.0.0.0:80` otherwise (the same for 443).
- **`localhost` means different addresses.** curl, Node and the `agama` CLI try `::1` first, Firefox
  tries `127.0.0.1` first. All of them use the other address when nothing listens on the first one.
- **Two layouts with Agama on ports 80 and 443 were tested and rejected**, because they depend on this
  order. With the gateway on `::1` and Agama on `127.0.0.1`, the browser of the live system went past the
  gateway. The opposite worked for Firefox, but then curl and the CLI went past it, the gateway could
  not use `0.0.0.0` or `::`, and which program got an address depended on the order of their start.
- **Chosen layout: Agama on another port, only on the loopback interface; the gateway has ports 80 and 443
  alone** (D16). It was tested with Agama on `127.0.0.1:9180` and the sockets `*:80` and `*:443`. One port
  is enough for Agama, because its server looks at the first byte of a connection (`is_ssl_stream()`) and
  accepts both HTTP and HTTPS.
  - `localhost`, `127.0.0.1`, `::1` and the network address all lead to the gateway, and the `agama` CLI
    works through it. Plain HTTP to the network address is redirected with 308.
  - **No request failed during the switch**: connections waited in the sockets until Agama was ready.
  - The gateway needs no capabilities, because systemd opens the ports.
  - The two loopback sockets for `inst.remote=0` were tested on a spare port only: both addresses answered,
    the network address refused the connection.
- All clients inside Agama use `http://localhost` with the default port, written in the code: the `agama`
  CLI (only a default), `agama-autoinstall`, the Ruby client and the kiosk script. They reach the
  gateway then.
- A redirect with nftables is not possible: the live image has neither `nft` nor the kernel modules.

**Restarting Agama from a pre-script**

- The script wrote the units and a drop-in for `agama-web-server.service`, and started
  `systemctl restart agama-web-server` with `systemd-run`, because the restart kills the script. It then
  slept, so that Agama stayed busy until it was stopped.
- `Wants=` and `After=` on the gateway's socket in the drop-in are enough: systemd stops Agama, opens the
  sockets and starts Agama in one transaction. Only the web server has to be restarted; Agama's D-Bus and
  storage services kept running, and Agama reported the same storage issue as after a restart of all its
  services (the VM has no valid storage proposal, so this has to be checked again with one).
- With **`inst.auto`**, `agama-autoinstall` was restarted too (`BindsTo=`) and **loaded the profile again
  completely**. Of three pre-scripts, the first and the gateway script were skipped the second time
  (their `.stdout` files exist), and the third one ran. The gateway was in place 3 s after the profile was
  loaded first.
- With **`agama config load`** the command fails with "Unauthorized", and the configuration is empty
  afterwards. Running the same command again works, and the script is skipped.
- Agama creates a new login secret at every start, so **every login becomes invalid**. The local browser
  has to be restarted: when Firefox was stopped, the kiosk script started it again after 1.3 s with the
  new token.
- `inst.solver_testcase=1`, added to `agama.conf` before the restart, worked, and the running daemon
  switched to the exact installation set by itself.

**The gateway**

- `/api/extensions/package-selector/api/data/status.json` returned 401 without a login, also from outside
  the VM, and the data with one. The login is checked with `GET /api/auth`. The cookie has no `Path`, so
  the browser sends it only below `/api` (§2.2).
- All default browser checks (§14) pass through it on the real ports, with Agama on port 9180. Earlier, one
  of three runs of `ui-extension` failed at its last click, on a link covered by another element; the
  repeated runs passed with and without the gateway, so it looks like a timing problem of the test.
- It works with Agama's own certificate, so there is no additional certificate warning.
- Time of `GET /api/status` (p50 / p95): 0.19 / 0.23 ms directly, 0.58 / 0.78 ms through the gateway with
  reused connections to Agama, 0.90 / 1.57 ms with a new connection for every request.
- Memory: 22–28 MB anonymous (`RssAnon`).

**Failures**, with the loopback sockets held by a systemd socket unit and passed to Node
(`listen({ fd: 3 })`):

- `kill -9` during a request about every 20 ms: **no request failed** in three tests, the slowest took
  0.11–0.44 s. Connections wait in the socket until the service runs again.
- A gateway that always exits: with a limit of five starts in 10 s, systemd gives up and closes the
  sockets (`service-start-limit-hit`). **Without a limit the sockets stay open.** With the settings of
  §6a.1 a gateway was broken for 25 s (8 restarts) and then repaired. A local and a remote request and an
  `agama config show`, all started while it was broken, were answered within 0.8 s after the repair.
- A drop-in written by a unit during a running start transaction, followed by `daemon-reload`, is used by
  a unit that starts later in the same transaction (tested with stand-in units). A new `Wants=` is not
  added to that transaction, so the socket has to be started with `systemctl start --no-block`.

### 2.18 Milestone M7 findings (2026-12-25)

Checked on the same VM with the final code, on the real ports. **Not tested yet: a real boot with
`inst.dud=`, the RPM itself, and a complete installation.**

- **All default browser checks pass through the gateway** (`smoke`, `select-apply`, `search-bench`: p95 14 ms,
  `install-set`: at most 442 ms, `ui-extension`), and so does the new `gateway` check: no data without a login
  on every address (IPv4 and IPv6), 308 for plain HTTP from the network, and `rpm -V agama-web-ui`
  reports no changed file.
- **Added time** of `GET /api/status` (p50 / p95, a new connection for every request): 0.61 / 0.91 ms
  directly, 0.94 / 1.41 ms through the gateway.
- **Memory** (`RssAnon`): 24 MB after the start, 39 MB after 20,000 requests with 8 at the same time. The heap after a
  garbage collection stays at 8 MB, so nothing leaks.
- **Crashes** (`gateway-failure`): with a delay growing from 0.1 s to 5 s the fifth crash delayed a request by
  2.5 s, over the limit of §9. systemd counts all restarts since the unit was started, and never resets the
  counter. With a constant 0.3 s: five crashes, 245 requests, none failed, the slowest took 0.55 s.
- **Broken for 25 s and then repaired:** 55 failed starts, the socket stayed active, and the waiting requests
  (local, over the network and the CLI) were answered 0.6 s after the repair.
- **`bootstrap.sh`** with `agama config load`: the first command failed with "Invalid authentication token" after 2.5 s
  and the configuration was empty; the second one worked, the entry was removed from the config, and the
  installation set was exact. With `inst.auto` and `inst.install=0`: ready after 4 s, the profile was loaded
  again by itself, the scripts before and after ours ran once, the local Firefox was restarted with
  the new token, and no installation was started.
- **The boot order, without a boot:** the units installed as by the RPM, the web server stopped, then the
  boot-options unit and the web server started in one transaction, with `inst.remote=0`. The drop-in was
  used by the waiting web server, the gateway listened only on `127.0.0.1` and `[::1]`, the installer
  answered after 1.7 s and could not be reached from outside.

---

## 3. Options

### Option A – Pre-script snapshot into `web_ui` (idea 1)

The page PATCHes the config with a pre-script (each refresh needs a new name). The script parses
the metadata and writes JSON into `/usr/share/agama/web_ui/packages/data`.

- ➕ Simple, with no long-running process.
- ➖ Every refresh **adds another script to the config**, which pollutes exported profiles.
- ➖ Every refresh re-runs the whole config pipeline (about 1.3 s, storage proposal included), and
  the parsing (1–2 s) **blocks** that pipeline.
- ➖ Every refresh writes new data files to the root, and that RAM is never freed (§2.1), unless
  the script writes into `/run` as Option C does.
- ➖ Pre-scripts run _before_ `software_config`. A refresh triggered together with a repository
  change sees stale metadata, so the page has to do it in two steps.
- ➖ Nothing reacts to changes made by other clients, profile loads or registration.
- ➖ A failure shows a blocking retry question in the main UI.

### Option B – Separate HTTPS helper server on its own port (idea 2)

A Node/TypeScript server is injected by a pre-script or DUD and listens on, for example, `:9443`.
There are two sub-variants, depending on where the page comes from.

- **B1 – page in `web_ui`, data from the helper.** The page's `fetch()` to `https://host:9443`
  **fails silently** until the user has accepted that self-signed certificate separately; Firefox
  stores certificate exceptions per host:port. **Not viable** without an extra manual step.
- **B2 – the helper serves the page too** (`https://host:9443/`). The top-level navigation shows
  the certificate warning, so the user can accept it. The helper reaches Agama as a **reverse
  proxy**: it forwards `/api/*` and the WebSocket upgrade to `http://localhost`, passing the user's
  cookie and token through and rewriting `Origin` (§2.6b). From the browser's point of view
  everything is then same-origin. Cookies are not port-scoped, so the login cookie is shared with
  the Agama UI on `:443`.
- ➕ On-demand queries ("what-if": selecting X adds N packages, file search) and data that requires
  authentication (the helper validates the caller with `GET http://localhost/api/auth`).
- ➖ A second TLS endpoint with one more certificate warning, an extra open port (firewalled on
  some products), and one more root-owned network service.
- ➖ The data still has to be indexed. B changes only how it is delivered, so it can be layered on
  top of C later (§12).

### Option C – Background indexer publishing static files (**used until version 0.12, then with E**)

A small Node daemon (TypeScript, bundled into a single `.mjs` file with no runtime dependencies)
is started **once** as a transient systemd unit, by a pre-script or a DUD. It:

1. watches the libzypp metadata under `/run/agama/zypp` and Agama's WebSocket (an API client
   authenticated with `/run/agama/token`);
2. regenerates a compact, precompressed, content-addressed package index into
   `/run/agama-package-selector/data/` (tmpfs, served through the symlink
   `/usr/share/agama/web_ui/packages/data`) whenever the repositories change;
3. publishes the **installation set** as a static file after each software proposal change. It
   is **exact** when Agama runs with `inst.solver_testcase=1`, because it is read from
   `/run/agama/testcase/solver.result`, and otherwise **estimated** with a read-only
   `zypper --dry-run`;
4. deletes all its data and exits when the installation starts, to give the RAM back (§6.8).

The page loads everything from the Agama origin, so there is no extra port, TLS, CORS or
authentication layer.

- ➕ The data refreshes automatically, whoever changed the repositories (UI, profile, CLI,
  registration).
- ➕ Exactly one pre-script, run once, so the pipeline is not blocked repeatedly (the script
  returns in well under a second).
- ➕ Parsing runs off the config pipeline, at low CPU and I/O priority.
- ➖ Data files are readable without login, like every other static file (§10).
- ➖ Depends on Node being in the live image (mitigation: Option D as fallback).
- ➖ No synchronous on-demand queries. The estimate is precomputed per proposal change, and
  "what-if" questions are not possible. A local HTTP endpoint can be added later if needed (§12).

### Option D – Client-side parsing of the raw cache (no daemon)

A pre-script creates a single symlink, `web_ui/packages/raw → /run/agama/zypp/var/cache/zypp/raw`.
The browser downloads `repomd.xml` and `primary.xml.zst` itself and parses them in a Web Worker
(WASM or JS zstd, streaming XML scanner).

- ➕ No daemon and no Node. The data is always fresh: it is Agama's own cache.
- ➖ The browser downloads 17.5 MB and parses 175 MB of XML per load. `no-store` prevents HTTP
  caching, so IndexedDB is needed.
- ➖ **The repository list cannot be discovered**: `ServeDir` has no directory listing and the API
  does not expose repositories. Aliases would have to be guessed (`agama-N`, the config's
  `extraRepositories`), which fails for SCC service repos.
- ➖ No solver estimate. The symlink exposes the raw cache without login. Never link anything else
  (for example `credentials.d`).
- Kept as the **fallback** if Node is ever dropped from the image.

### Option E – REST API gateway in front of Agama (**chosen, on top of C**)

The indexer of Option C stays, but its data is not published as static files. A small separate
service takes Agama's place on ports 80 and 443. It answers requests below
`/api/extensions/package-selector/` and forwards everything else, the WebSocket included, to Agama,
which listens on another port of the loopback interface (§2.17).

- ➕ **The data needs the Agama login.** No file of ours is public except the page itself.
- ➕ The same origin, port and certificate as Agama, unlike Option B.
- ➕ A real REST API: on-demand queries and events can be added (§12).
- ➕ The UI extension's script tag is added to the response, so **no Agama file is modified** (§6.6).
- ➕ The path is the one proposed for a future extension API of Agama (`extending.md`). If Agama
  gets one, the gateway can be dropped without changing the page.
- ➖ **All traffic of the installer goes through it**, also during the installation and from
  `agama-autoinstall`. It must therefore be small, separate from the indexer and fail safely (§6a.6).
- ➖ Agama has to be started with another port. The bootstrap pre-script has to **restart Agama's web server**, which
  loses the configuration and the logins (§7.1).
- ➖ Only one gateway can own the ports. Another extension doing the same would conflict with it.
- ➖ About 28 MB of RAM during the installation too, when the indexer has already exited.

### Rejected

- **Browser fetching mirrors directly:** download.opensuse.org has no CORS guarantees, offline
  media (`dir:`, `hd:`, `cd:`) is unreachable, and SCC repos need authentication.
- **Scraping the Agama terminal WebSocket** (`/api/terminal/ws`): a root shell over a pty; fragile
  and an abuse of a debugging feature.
- **Parsing libsolv `.solv` files in TypeScript:** an undocumented binary format that is
  version-dependent.
- **`zypper search` as the main index source:** no summaries in the output, and it is slower than
  parsing `primary.xml`. It is kept as a fallback for non-rpm-md repos (§6.3).

### Comparison

| Criterion                                                                   | A                      | B2    | **C**                                                               | D                      |
| --------------------------------------------------------------------------- | ---------------------- | ----- | ------------------------------------------------------------------- | ---------------------- |
| Automatic refresh on repo changes                                           | ✗                      | ✓     | **✓**                                                               | ✓                      |
| No extra port / TLS / certificate warning                                   | ✓                      | ✗     | **✓**                                                               | ✓                      |
| Config pollution                                                            | one script per refresh | none  | **none** (DUD; the pre-script entry is removed automatically, §6.7) | 1 script               |
| Installation set (exact with `inst.solver_testcase=1`, otherwise estimated) | ✗                      | ✓     | **✓**                                                               | ✗                      |
| "What-if" queries on demand                                                 | ✗                      | ✓     | ✗ (later via §12)                                                   | ✗                      |
| Data readable without login                                                 | yes                    | no    | **yes** (sanitised, §10)                                            | yes                    |
| Browser load cost                                                           | ~1.5 MB                | small | **~1.5 MB**                                                         | ~18 MB + heavy parsing |
| Runtime dependency on the live image                                        | Node                   | Node  | **Node**                                                            | none                   |

**Decision (2026-12-20): Option C.** The daemon's core (indexing, installation set, Agama client) does not
depend on how the data is delivered. A B2 reverse-proxy mode for on-demand queries, or the D
fallback, can therefore be added later without changing the page's data model.

**Decision (2026-12-25, D13): Option E on top of C.** The indexer, the data formats and the page stay;
the delivery of the data changes. Compared with the table above, E has C's values except: the data is
**not** readable without a login, and "what-if" queries become possible. The static files of C are
removed; there is only one way to get the data.

Boot options are acceptable, so the recommended setup is
`inst.dud=<url>/agama-package-selector.rpm`: deployment at boot with no config pollution
(§7.2), and an exact installation set, because the RPM turns on `inst.solver_testcase=1` (§6.4,
D11).

---

## 4. Architecture

```
 Browser (https://<host>/packages/)              Agama live system
 ┌───────────────────────────────┐        ┌──────────────────────────────────────────────────┐
 │ React + PatternFly page       │ HTTPS  │ agama-package-selector-gateway (Node, §6a)       │
 │  ├─ Agama API client ─────────┼───────►│  ports 80 and 443                                │
 │  ├─ WebSocket client ─────────┼───────►│  ├─ /api/extensions/package-selector/…           │
 │  ├─ Data loader ──────────────┼───────►│  │    login check: GET /api/auth ──────────────┐ │
 │  └─ Search Web Worker         │        │  │    then ──► unix socket api.sock ─────────┐ │ │
 │ Agama UI + ui-extension.js ───┼───────►│  └─ everything else, /api/ws ──────────────┐ │ │ │
 └───────────────────────────────┘        │                                            ▼ │ ▼ │
                                          │ agama-web-server (127.0.0.1:9180)            │   │
                                          │  ├─ /api/auth, /api/config, /api/ws, …       │   │
                                          │  └─ ServeDir web_ui, with packages/ (page)   │   │
                                          │                                              ▼   │
                                          │ agama-package-selector.service (Node, §6)        │
                                          │  ├─ REST API on api.sock (§6.9)                  │
                                          │  ├─ watches /run/agama/zypp (repos, raw)         │
                                          │  ├─ WS client http://localhost/api/ws            │
                                          │  │    (Bearer /run/agama/token)                  │
                                          │  ├─ indexer: primary.xml → /run/…/data           │
                                          │  └─ install set: /run/agama/testcase/            │
                                          │       solver.result (exact), or fallback:        │
                                          │       ZYPP_READONLY_HACK=1 zypper --root         │
                                          │       /run/agama/zypp install --dry-run          │
                                          └──────────────────────────────────────────────────┘
```

The `agama` CLI, `agama-autoinstall`, the kiosk script and the daemon use `http://localhost` and go
through the gateway too, so every client sees the same.

### 4.1 Files on the live system

| Path                                                                            | Owner                         | Content                                                                                                                                        |
| ------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `/usr/share/agama/web_ui/packages/index.html`, `assets/*` (+ `.gz`)             | deployment                    | The page (Vite build, relative base).                                                                                                          |
| `/run/agama-package-selector/`                                                  | systemd (`RuntimeDirectory=`) | Created when the unit starts; **removed by systemd when the unit stops**. Kept across automatic restarts (`RuntimeDirectoryPreserve=restart`). |
| `/run/agama-package-selector/data/status.json` (+`.gz`)                         | daemon                        | Daemon state (§5.1). Small, rewritten often.                                                                                                   |
| `/run/agama-package-selector/data/manifest.json` (+`.gz`)                       | daemon                        | Points to the current generation (§5.2).                                                                                                       |
| `/run/agama-package-selector/data/<generation>/…`                               | daemon                        | Index, detail shards, patterns, product (§5.3–5.6).                                                                                            |
| `/run/agama-package-selector/data/estimate-<id>.json`                           | daemon                        | Estimated install set (§5.7).                                                                                                                  |
| `/usr/share/agama/web_ui/packages/ui-extension.js`                              | deployment                    | Agama UI extension: the packages summary in the overview's Software card and the Software page section (§8.9).                                 |
| `/usr/lib/agama-package-selector/indexer.mjs`                                   | deployment                    | Bundled daemon.                                                                                                                                |
| `/usr/lib/systemd/system/agama-package-selector.service`                        | DUD only                      | Static unit; pre-script deployments use `systemd-run`.                                                                                         |
| `/run/agama-package-selector/api.sock`                                          | daemon                        | Unix socket of the REST API (§6.9), mode 0600.                                                                                                 |
| `/usr/lib/agama-package-selector/gateway.mjs`                                   | deployment                    | Bundled gateway (§6a).                                                                                                                         |
| `agama-package-selector-gateway.{socket,service}`                               | gateway setup, deployment     | Units of the gateway (§6a.1). The service comes with the deployment, the socket is written to `/run/systemd/system/` by the setup.             |
| `/run/systemd/system/agama-web-server.service.d/50-agama-package-selector.conf` | gateway setup                 | Drop-in which starts Agama's web server on port 9180 (§6a.2).                                                                                  |
| journal (`journalctl -u agama-package-selector`)                                | daemon                        | Logs.                                                                                                                                          |

### 4.2 Access to the data

- The page and the UI extension read the data from `/api/extensions/package-selector/api/data/`, a
  constant in `packages/shared`. File names in the rest of this document are relative to it.
- It needs the Agama login. The page itself and its scripts are static files of Agama's web server and
  do not.
- **If the gateway cannot be used** (§6a.2), the extension is not available: Agama's own UI looks as
  usual, and `/packages/` says that the service is not running (§8.8). There is no fallback to public
  files.

---

## 5. Data formats

All TypeScript types live in the shared package (`packages/shared/src/data.ts`) and are used by
both the daemon and the page.

**Write policy and RAM budget.** `data/` lives on tmpfs (`/run/agama-package-selector/data`,
served by the daemon's REST API, §6.9). It still uses RAM, so it has a budget of
**≤ 60 MB in total, both kept generations included**. Unlike files on the root (§2.1), the space is
returned when old generations are pruned, and all of it when the daemon releases the data at the
start of the installation (§6.8). Nothing that the daemon rewrites is ever written to the root;
the only root writes are the one-time deployment.

- Every JSON file is written **only** gzipped (level 6, `.gz`), with no plain copy. The REST API sends it
  with `Content-Encoding: gzip` (§6.9). Level 6 gives the same size as
  level 9 in about 60 % of the time (§2.8.6).
- Measured size of one generation: about **12 MB** for Tumbleweed and 8.4–10.8 MB for Leap 16.1
  (§2.8.6). Two kept generations plus the one being written stay below 40 MB.
- The daemon checks the size of each generation it writes. If a generation exceeds 25 MB, it is
  regenerated without `requires`/`recommends`/`supplements`/`provides` in the details, and a
  warning is logged.

**Atomic publishing:** write into `data/.tmp-<random>/` → `rename()` it to `data/<generation>/` →
write `manifest.json.tmp` → `rename()`. Readers therefore never see a partial generation. The
current and the previous generation are kept, so in-flight page loads keep working; older ones
are deleted.

### 5.1 `status.json`

```ts
interface DaemonStatus {
  formatVersion: 1;
  daemonVersion: string;
  state: "starting" | "waiting-for-repos" | "indexing" | "estimating" | "ready" | "error";
  message?: string; // human-readable, English
  generation?: string; // current index generation (= manifest.generation)
  estimateId?: string; // current estimate file id, if any
  estimateState?: "disabled" | "pending" | "ok" | "failed" | "conflict";
  estimateSource?: "agama-testcase" | "zypper-dry-run"; // source selected by §6.4 (D2)
  bootstrapEntryRemoved?: boolean; // §6.7 (D6)
  updatedAt: string; // ISO 8601
}
```

### 5.2 `manifest.json`

```ts
interface Manifest {
  formatVersion: 1;
  generation: string; // sha256 (hex, first 16 chars) of daemonVersion + every repo fingerprint
  createdAt: string;
  packageCount: number; // number of variants in index
  nameCount: number; // number of distinct names
  repositories: RepoInfo[];
  files: {
    index: string; // "<generation>/index.json"
    detailShards: { pathTemplate: string; count: number }; // "<generation>/details/{shard}.json", 256
    patterns?: string; // "<generation>/patterns.json"
    product?: string; // "<generation>/product-<hash>.json"
  };
}

interface RepoInfo {
  id: number; // index used in PackageIndex.repo
  alias: string;
  name: string;
  url: string; // SANITISED: no userinfo, no query string, no fragment (§10)
  priority: number; // libzypp: lower = preferred, default 99
  enabled: boolean;
  type: "rpm-md" | "susetags" | "plaindir" | "unknown";
  status: "ok" | "unsupported" | "no-metadata" | "error";
  message?: string;
  packageCount: number;
  revision?: string; // repomd.xml <revision>
}
```

### 5.3 `<generation>/index.json` – columnar package index

One entry per **variant** (a name + edition + arch + repo combination). It is stored
column-oriented, with interned strings, to keep the JSON small and fast to parse. The rows are
sorted by `name` in byte order, then by repo priority, then by edition, descending.

```ts
interface PackageIndex {
  formatVersion: 1;
  generation: string;
  count: number;
  archs: string[]; // interned, e.g. ["noarch","x86_64","i586"]
  licenses: string[]; // interned
  name: string[]; // length = count
  edition: string[]; // "[epoch:]version-release"
  arch: number[]; // index into archs
  repo: number[]; // RepoInfo.id
  summary: string[];
  installSize: number[]; // bytes (<size installed>)
  downloadSize: number[]; // bytes (<size package>)
  license: number[]; // index into licenses
  flags: number[]; // bit 0: is a pattern package (provides "pattern()"),
  // bit 1: -debuginfo/-debugsource, bit 2: -devel (not for patterns),
  // bit 3: not used, bit 4: -32bit/-64bit (multilib, not for patterns),
  // bit 5: hardware ("modalias(...)", also inside a rich dependency, in the
  //        supplements, enhances or provides; or provides "firmware(...)"),
  // bit 6: localization (provides "locale(...)"),
  // bit 7: product (provides "product(<name>)"),
  // bit 8: documentation (-doc, -docs, -doc-html, -doc-pdf),
  // bit 9: desktop application (provides "application()")
  patternNames?: Record<string, string>; // package name → name in its "pattern() = <name>"
  productNames?: Record<string, string>; // package name → name in its "product(<name>)"
}
```

Size budget: **≤ 2 MB gzipped** for Tumbleweed OSS, non-oss and update together (the row-based
measurement was 1.49 MB).

### 5.4 `<generation>/details/<shard>.json` – lazily loaded details

`shard = fnv1a32(name) % 256`, written as two lowercase hex digits (`00`…`ff`).

```ts
type DetailShard = Record<string /* name */, PackageDetail[] /* one per variant, same order as index */>;

interface PackageDetail {
  edition: string;
  arch: string;
  repo: number;
  description: string;
  url?: string; // upstream URL
  sourceRpm?: string;
  buildTime?: number; // unix seconds
  requires?: string[]; // capability names only, without rpmlib(...) and without
  recommends?: string[]; // file paths; deduplicated; each list capped at 200 entries
  supplements?: string[];
  provides?: string[]; // capped at 50, without file paths
}
```

Size budget: about 100 KB gzipped per shard on average (measured: 40 KB average, 53 KB maximum
for Tumbleweed, §2.8.6). A shard is fetched when its details
drawer is opened, and kept in an in-memory LRU of 32 shards.

### 5.5 `<generation>/patterns.json`

Built from pattern packages (packages that provide `pattern() = <name>`). As in libsolv, `%2d` in the
name is decoded (`base%2d32bit` is `base-32bit`).

```ts
type PatternMap = Record<
  string /* pattern name */,
  {
    package: string; // e.g. "patterns-kde-kde"
    visible: boolean; // offered to the user, see below
    requires: string[]; // package names (capabilities that resolve to a package name in the index)
    recommends: string[];
  }
>;
```

`visible` follows libzypp's `Pattern::userVisible()`: the package provides `pattern-visible()`, or
`pattern-visible() = <package>` and that package is in the index. On Tumbleweed 103 of 224
patterns are visible.

The page builds the reverse map (package → patterns) itself.

### 5.6 `<generation>/product-<hash>.json`

Written as `<generation>/product-<hash>.json`, where the hash covers the content. It is read
from `/usr/share/agama/products.d/*.yaml` for the product in `GET /api/config` (`product.id`). The daemon bundles a YAML parser (the `yaml` npm package, bundled by esbuild).

```ts
interface ProductInfo {
  id: string;
  mode?: string;
  baseProduct?: string;
  mandatoryPackages: string[];
  optionalPackages: string[];
  mandatoryPatterns: string[];
  optionalPatterns: string[];
}
```

`mode` is the product mode from `GET /api/config` (`product.mode`), or the product's first mode
when the config names none. The lists are those of the base product merged with the mode's, in
the way Agama merges them (the mode's entries come first; a mode's `base_product` wins).

The product can change without the repositories changing. In that case the daemon writes a new
`product-<hash>.json` into the current generation, rewrites the manifest to point to it, and keeps
the generation.

### 5.7 `estimate-<id>.json` – installation set (exact or estimated)

```ts
interface InstallEstimate {
  formatVersion: 1;
  id: string; // sha256 prefix (16 hex digits) of source + generation + the inputs
  // (zypper, §6.4.1) or the solver.result content (testcase, §6.4.0)
  source: "agama-testcase" | "zypper-dry-run"; // exact (inst.solver_testcase=1) vs. estimate
  generation: string; // index generation that was current when it was computed
  computedAt: string;
  durationMs: number;
  result: "ok" | "conflict" | "failed";
  problems?: string[]; // on conflict: zypper "Problem:" texts, or solver.result "problem … info" texts
  message?: string; // on failure: zypper's error messages
  inputs?: {
    // zypper only
    product?: string;
    patterns: string[];
    packages: string[]; // everything requested, including the skipped names
    skippedUnknown: string[]; // names zypper did not find; not passed in the final run
    systemSupplements?: string[]; // what zypper inr selects for the hardware etc. (§6.4.1), as passed in the final run
    onlyRequired: boolean;
  };
  packages: { name: string; edition: string; arch: string; repo: string /* alias */ }[];
  patterns: string[]; // pattern names in the transaction (solver.result "pattern:" lines, zypper type="pattern")
  products: string[]; // product names in the transaction
}
```

The file carries no sizes: the page shows Agama's own `usedSpace` (§8.5), so the daemon needs no
index to publish it.

---

## 6. The daemon (`packages/indexer`)

### 6.1 Runtime and process model

- Node ≥ 24 (every supported product ships it, §2.8.2). TypeScript 5 targeting ES2023, bundled
  with esbuild into `indexer.mjs`. The only runtime libraries are bundled ones (`yaml`). There is
  no XML library; a hand-written streaming scanner is used (§6.3).
- **Decompression:** `.zst` uses `zlib.createZstdDecompress`, and `.gz` uses `zlib.createGunzip`.
  For `.xz`, spawn `xz -dc` if it exists; otherwise the repo is reported as `unsupported`. At
  startup the daemon checks `process.versions.node` and the presence of
  `zlib.createZstdDecompress`. If either check fails, it writes `status.state = "error"` with
  "Node 24 or newer is required", and exits with status 0, so that systemd does not restart it.
- Started as the transient unit `agama-package-selector.service`:

  ```sh
  systemd-run --unit=agama-package-selector --collect \
    -p Type=exec -p Restart=on-failure -p RestartSec=5 \
    -p Nice=10 -p IOSchedulingClass=idle -p MemoryMax=1G \
    -p ProtectHome=yes -p PrivateTmp=yes \
    -p RuntimeDirectory=agama-package-selector -p RuntimeDirectoryPreserve=restart \
    -p "Environment=MALLOC_ARENA_MAX=2 MALLOC_TRIM_THRESHOLD_=131072" \
    /usr/bin/node --max-semi-space-size=4 --max-old-space-size=256 \
      /usr/lib/agama-package-selector/indexer.mjs
  ```

  - The node flags keep V8 from growing the young generation and the heap far beyond what the
    data needs (without them a reindex peaked at 373 MB, §2.9).
  - The malloc variables limit glibc to two arenas and make it return freed memory early. Most
    of a reindex's memory is native (zlib streams, Buffers) and is allocated from the libuv
    thread pool, which otherwise spreads it over one arena per thread. Measured on the VM: the
    peak of a reindex goes from 229 to 199 MB, and repeated reindexes in one process stop
    growing (§2.9).
  - `MemoryMax=1G` is a safety cap, not a working budget (§9). It is about 2.5 × the peak of a
    synthetic 158k-variant reindex (390 MB). If it is ever hit, the kernel's OOM killer picks
    the largest process in the unit, which is the reindex child. The daemon then reports
    `status.state = "error"` ("the reindex process was killed by SIGKILL") and tries again on
    the next repository change. It does not restart in a loop, and the previous generation stays
    published.

  `RuntimeDirectory=` creates `/run/agama-package-selector` (mode 0755) before the start, keeps it
  across `Restart=on-failure` restarts, and removes it when
  the unit stops for any other reason: a clean exit (§6.8), `systemctl stop`, or a kill. Checked
  on the VM (§2.1). A clean exit (status 0) is not restarted by `Restart=on-failure`.

- **No reindex after a crash:** at startup, and before every reindex, the daemon compares the
  manifest's `generation` with `generationId(daemon version, arch, withDeps, fingerprint)` for
  the current repositories (both `withDeps` values), and checks that the generation's
  `index.json.gz` exists. If they match, it only marks the status `ready`, re-checks the
  product and publishes the installation set again (§6.4), because the new `status.json` does not
  name it yet. The set is the same one, so in the zypper mode the kept file is used.
- **REST API:** the daemon serves the data on its unix socket (§6.9).
- **Startup outside `configuring`:** if `GET /api/status` reports another stage, the daemon logs
  it and exits with status 0 at once, before indexing anything (§6.8).

- A single daemon process with a serial job queue. Jobs are `reindex`, `product` and `estimate`.
  Requests for a job already in the queue are merged.
- **Each reindex runs in a short-lived child process:** `child_process.fork()` of the same
  `indexer.mjs` with the hidden first argument `--reindex-worker` and the daemon's node flags. It
  receives the discovered repositories, the product and the output directory over the IPC
  channel, writes the generation and the manifest, replies with the result and exits.
  - Why: glibc does not return the native memory of a reindex to the system while the process
    lives. In one process, the daemon stayed at 180–220 MB RSS between reindexes, and the peak
    grew with every reindex (247 → 274 → 319 MB over three reindexes on the VM without the
    malloc variables). With the child, the daemon idles at its baseline, and every reindex peaks
    like the first one.
  - An abort (Agama becomes busy, a stage change, SIGTERM) sends SIGTERM to the child, which
    stops at the next chunk, removes its temporary directory and exits; SIGKILL follows after
    5 s. The child also aborts when the IPC channel closes (the daemon died). systemd's default
    `KillMode=control-group` stops it with the unit anyway.
  - `--once` runs the reindex in-process (the process exits right after it).
- **CLI flags** (complete list):

  | Flag                              | Default                                | Meaning                                                                             |
  | --------------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------- |
  | `--root <dir>`                    | `/run/agama/zypp`                      | libzypp root to read                                                                |
  | `--arch <arch>`                   | from `process.arch`                    | System architecture for the arch filter (§6.3)                                      |
  | `--out <dir>`                     | `/run/agama-package-selector/data`     | Output directory (tmpfs, §4.1)                                                      |
  | `--agama-url <url>`               | `http://localhost`                     | Agama API base URL                                                                  |
  | `--token-file <file>`             | `/run/agama/token`                     | API token                                                                           |
  | `--testcase-dir <dir>`            | `/run/agama/testcase`                  | Solver testcase directory (§6.4.0)                                                  |
  | `--cmdline-file <file>`           | `/run/agama/cmdline.d/agama.conf`      | Boot options as Agama sees them (§6.4)                                              |
  | `--products-dir <dir>`            | `/usr/share/agama/products.d`          | Product definitions (§5.6)                                                          |
  | `--poll-interval <s>`             | `60`                                   | Safety poll interval in seconds (§6.2, layer 3)                                     |
  | `--no-estimate`                   | off                                    | Do not publish an installation set                                                  |
  | `--socket <file>`                 | `/run/agama-package-selector/api.sock` | Unix socket of the REST API (§6.9)                                                  |
  | `--remove-bootstrap-entry=<name>` | –                                      | Remove that pre-script from the config (§6.7)                                       |
  | `--once`                          | off                                    | Index once and exit; no Agama connection needed (tests against `sources/repodata/`) |
  | `--debug`                         | off                                    | Verbose logging                                                                     |
  | `--version`                       | –                                      | Print the version and exit                                                          |

  Test hook: the environment variable `APS_TEST_NO_WATCH=1` disables the layer 2 watches, so
  that the integration tests can check the safety poll alone.

  Test hooks of the installation set (§6.4): `APS_TEST_ZYPPER` replaces the `zypper` command,
  and `APS_TEST_TESTCASE_WAIT_MS` shortens the 10 s wait for `solver.result`.

  While Agama's API is not reachable at startup (for example at boot, §7.2), the daemon retries
  with a backoff of 1 s doubling up to 5 s.

### 6.2 Change detection

- **Repository fingerprint**: for each `*.repo` in `<root>/etc/zypp/repos.d`, record the alias,
  enabled flag, priority, name, and the sanitised `baseurl`; for its raw cache, record the
  `repomd.xml` mtime and size plus the primary checksum taken from `repomd.xml`. Computing it
  costs a few `stat()` calls and reading one `repomd.xml` per repository.
- **The fingerprint comparison is the single source of truth.** The triggers below never start a
  reindex directly. They only call `scheduleCheck(reason)`, which:
  - coalesces calls within **1 s** (debounce; an event burst during a refresh leads to one check);
  - then recomputes the fingerprint;
  - queues `reindex` only if it changed and the quiet period (below) allows it.
    The reason is logged at debug level.
- **Three trigger layers:**

  | Layer                                            | Trigger                                                                                                                   | Covers                                                                                                                                                                                                                                        |
  | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | 1. **Agama events** (primary)                    | `TaskFinished{software_config}`, `SystemChanged{software}`, `ProgressFinished{software}`, and every WebSocket (re)connect | Every repository change. They all happen inside Agama's software service, which always ends with these events (§2.3). A reconnect after an Agama restart covers the wipe of `/run/agama/zypp`. The events arrive when a change is _complete_. |
  | 2. **inotify on parent directories** (secondary) | Non-recursive `fs.watch` on `<root>/var/cache/zypp/raw/` and `<root>/etc/zypp/repos.d/`                                   | Changes while the WebSocket is down. The directory swap of a refresh shows up as rename events in `raw/`, and `.repo` writes as events in `repos.d/`.                                                                                         |
  | 3. **Safety poll** (last resort)                 | `scheduleCheck("poll")` every **60 s**                                                                                    | A watch that silently stopped working, or missed events (inotify queue overflow).                                                                                                                                                             |

- **Why not watch the files themselves:** both ways the target paths change replace the inode,
  which inotify follows: the directory swap of a refresh (§2.4), and the wipe and re-creation of
  `/run/agama/zypp`. Watching the parent directories `raw/` and `repos.d/` avoids the first. The
  re-arming watcher below handles the second.
- **Re-arming watcher (layer 2):** a small `PathWatcher` keeps each watch target alive.
  - If the target does not exist (yet), it watches the **deepest existing ancestor**, up to
    `/run/agama`, and on any event there re-resolves the path, descending as directories appear
    (`mkdir -p` creates them one by one).
  - If a watched directory goes away (`rename`/`error` event, or `ENOENT` on re-stat), it closes
    the watch, falls back to the ancestor watch, and calls `scheduleCheck("rearm")`.
  - After every (re)arm it calls `scheduleCheck("rearm")` once, because events between the
    directory appearing and the watch being added would otherwise be missed.
  - It does not use `fs.watch(…, {recursive: true})`: Node implements recursive watching on Linux
    in JavaScript, and that implementation has had correctness bugs. Only a handful of
    non-recursive watches are needed.
- **Other triggers:**
  - `TaskFinished{software_config}` and `ProposalChanged{software}` queue `estimate` (both
    arrive at the end of every software proposal, which every software config change causes).
    A published reindex queues `estimate` as well. These need no file watching.
- **Quiet period**: `reindex` and `estimate` run only while Agama is idle for the software scope,
  meaning `GET /api/status` lists no software progress and no running `software_config` task. If
  Agama starts refreshing during a job, the job is aborted and retried.
- **Installation stage:** the daemon follows `StageChanged` and `GET /api/status` (on every
  WebSocket reconnect and in the 60 s poll). As soon as the stage is no longer `configuring`, it
  **releases everything and exits** (§6.8).
- WebSocket client: Node's global `WebSocket` with
  `{headers: {Authorization: "Bearer <token>"}}` (checked on Node 24). Reconnect with exponential
  backoff (1 s → 30 s). The token file is re-read on every reconnect, and after a 401 the backoff
  restarts.

### 6.3 Reindex

1. Parse every `*.repo` (INI). Skip disabled repos, but list them in the manifest.
2. For each enabled repo:
   - `raw/<alias>/repodata/repomd.xml` exists → `rpm-md`. Find the `primary` location (`href`)
     and its checksum.
   - Otherwise, report `susetags`, `plaindir` or `no-metadata` accordingly. **Fallback (M6):**
     `ZYPP_READONLY_HACK=1 zypper -x search -s -t package -r <alias>`, which gives name, edition,
     arch and repo but no summary; the details come from `zypper -x info` on demand when the
     estimator runs.
3. Stream-decompress the primary and scan it. Split the stream into chunks at `</package>`
   (buffer carry-over between chunks). Process only `<package type="rpm">` elements. Extract:
   `name`, `arch`, `version@epoch/ver/rel`, `summary`, `description`, `url`, `size@package`,
   `size@installed`, `time@build`, `rpm:license`, `rpm:sourcerpm`, and the `rpm:entry@name`
   values in `rpm:provides/requires/recommends/supplements`.
   - Skip `arch="src"` and `arch="nosrc"`.
   - **Keep only installable architectures:** `noarch` plus the archs libzypp considers
     compatible with the system arch (a static table taken from libzypp `Arch.cc`; for example
     x86_64 → `x86_64`, its `x86_64_v2`…`v4` sub-archs, `i686`, `i586`, `i486`, `i386`;
     s390x → `s390x`, `s390`). Leap repositories contain all five architectures, and this filter
     halves the data (§2.8.6). The system arch comes from `process.arch`, or from `--arch`.
   - **Never hold the whole primary in memory:** the Leap 16.1 primary is 414 MB uncompressed,
     close to V8's maximum string length, and repositories only grow (§2.8.6). Decode each element separately from the stream.
   - Match each element in one pass (no regular expression per field); the naive spike needs
     4.2 s on the VM, close to the budget in step 5.
   - Decode XML entities (`&amp; &lt; &gt; &quot; &apos; &#N; &#xN;`) in text and attributes.
   - The parser is a pure function over a string chunk, so it can be unit-tested against the
     `sources/repodata/` fixture (52,722 packages).
4. Build the columnar index, detail shards, pattern map and product info. Write them atomically
   (§5).
5. Budgets on the VM: **≤ 5 s wall time and ≤ 300 MB peak RSS** for all Tumbleweed repos.
   **Measured (M1):** 2.0–2.3 s and 205–209 MB peak RSS of the reindex child for 53,330
   packages (11.7 MB), with the §6.1 unit settings, also with `Nice=10`/`IOSchedulingClass=idle`
   (§2.9).

### 6.4 Installation set (can be turned off with `--no-estimate`)

**Source selection (decision D2)** is automatic, with no configuration:

- If `inst.solver_testcase=1` is present in `/run/agama/cmdline.d/agama.conf` (the same parsing
  rule as Agama: the last occurrence wins), use **exact mode** (§6.4.0).
- Otherwise use the **zypper fallback** (§6.4.1).
- **Always on with the DUD RPM (D11):** its oneshot unit
  `agama-package-selector-boot-options.service` (`Before=agama.service agama-web-server.service`,
  `WantedBy=multi-user.target`) runs `/usr/lib/agama-package-selector/boot-options.sh`, which
  appends `inst.solver_testcase=1` to that file unless an `inst.solver_testcase` option is already
  there. A boot option wins, so `inst.solver_testcase=0` turns exact mode off. Agama reads the
  file only once, when it starts (`agama-software/src/service.rs`), so the unit must run before
  it; the file is written in the initrd (`99agama-cmdline`), and the DUD files are in the root
  before the switch to it (§7.2). The same unit prepares the
  gateway (§6a.2).
- **Also on with the other deployments:** the bootstrap pre-script (§7.1) and the development
  deployment (§7.3) restart Agama's web server anyway, and add the option before.
- In exact mode, if no new `solver.result` appears within 10 s after a software proposal finished
  (for example because Agama failed to write it), compute a zypper estimate for that proposal and
  log a warning. Exact mode is tried again on the next proposal.
- `status.json` reports the source in use, so the page can label the set (§8.5), together with
  `estimateId` and `estimateState` (`pending` while zypper runs, then the result, or `disabled`
  with `--no-estimate`). While zypper runs, a `ready` state becomes `estimating` and goes back to
  `ready` afterwards; other states (an error, waiting for repositories) are left alone.
- **Triggers:** the end of every software proposal and every published reindex (§6.2). The job
  runs in the daemon process itself (it needs no index and little memory), in the serial queue
  after `reindex` and `product`, and only while Agama is idle. It is skipped while the daemon
  waits for repositories, because the published generation is stale then.
- Old estimate files are deleted after each publish; the current one and the newest other one
  are kept, so undoing a change re-publishes a kept file without running zypper again.

#### 6.4.0 Exact mode (preferred): Agama's solver testcase

1. After `ProposalChanged{software}` / `TaskFinished{software_config}`, and only once Agama is
   idle (§6.2), read `/run/agama/testcase/solver.result`. Agama writes the final file a few
   milliseconds _before_ those events (§2.13), so no stability wait is needed. The file belongs
   to the current proposal if its mtime is at most 1 s older than the last
   `TaskStarted{software_config}`; an older file (or none) arms the 10 s zypper fallback of §6.4.
   During a proposal the directory is deleted and re-created (§2.8.5), so a missing file while
   Agama is busy is not an error. The id is a hash of the content, so an unchanged result is not
   published again.
2. Parse each `install <name>-<edition>.<arch>@<alias>` line:
   - the alias is after the last `@`;
   - the arch is after the last `.` of what remains;
   - the edition is the last two `-` separated fields (version and release, with an optional
     `epoch:`);
   - the name is the rest.
     Names with a `pattern:` or `product:` prefix go to `patterns`/`products` instead of
     `packages`. Other prefixes (for example `patch:`) are ignored.
   - `problem <id> info <text>` lines (after a failed solve, §2.8.5) set `result: "conflict"`;
     each `info` text becomes one entry in `problems`. `problem <id> solution …` lines are
     ignored (Agama does not offer solutions). The `install` lines are still published: they are
     the transaction without the conflicting requests, and the page labels them as such.
   - Other line types (for example `erase`) are counted, logged at debug level and ignored.
3. The file carries no sizes. The page shows Agama's own `usedSpace` instead (§8.5).
4. Publish with `source: "agama-testcase"`. The page shows the
   number of packages without "(estimate)".
5. Never modify or delete the testcase directory, which belongs to Agama.

Without the boot option, Agama still writes a testcase after a failed solve (§2.8.5). The source
selection (D2) is not affected: in fallback mode the daemon ignores the testcase directory and
uses the zypper result, which reports the same conflict.

#### 6.4.1 Fallback: zypper dry-run estimate (used when exact mode is not available)

1. Read `GET /api/config` (`software.packages`, `software.onlyRequired`) and `GET /api/proposal`
   (the pattern states and `usedSpace`).
2. Build the inputs, mirroring what Agama asks its solver for (`agama-software` `state.rs`):
   - `product:<base_product>` (from the product file, §5.6);
   - the product's mandatory and optional patterns, plus the patterns whose proposal state is
     `user` or `auto`, passed as `pattern:<name>`;
   - the product's mandatory and optional packages, the kernel (`software.kernel` of the product
     file, default `kernel-default`), and the names from `config.software.packages`;
   - the **system supplements** (`inputs.systemSupplements`), unless `onlyRequired` is set
     (libsolv then ignores supplements in Agama as well). They stand in for Agama's "install new
     recommends" solver mode, which `zypper install` cannot use (§2.13):
     - run `zypper … -x inr --dry-run --no-recommends` once per generation and keep the result
       in memory;
     - of the listed packages, keep those with a `supplements` entry that starts with
       `modalias(`, `filesystem(` or `locale(`, read from the generation's detail shards (§5.4).
       Their dependencies are left to the install run, which picks alternatives consistently
       with the rest of the selection;
     - if inr fails, the estimate goes on without them and a warning is logged.
       All lists are deduplicated and sorted.
3. `id = sha256("zypper-dry-run" + generation + JSON of the inputs)`. If that is the current
   estimate, nothing happens; if a kept file has this id, it is re-published (only `status.json`
   changes) and zypper does not run.
4. Run:

   ```sh
   ZYPP_READONLY_HACK=1 ZYPP_LOGFILE=/dev/null \
     zypper --root /run/agama/zypp --non-interactive --no-refresh -x \
     install --dry-run --auto-agree-with-licenses [--no-recommends] <inputs…>
   ```

   with a 60 s timeout. Parse the `<solvable type="package" …>` elements of the install list.
   A conflict is exit code 4 with a `<prompt>` element instead of the install list (§2.8.3): it
   sets `result: "conflict"`, and the text of each `<description>` that starts with
   `Problem:` becomes one entry in `problems` (the "Solution n" lines are dropped). Other non-zero
   exits set `result: "failed"`, with zypper's error messages in `message`.
   - **Unknown names:** exit code 104 with `No provider of 'x' found.` and an empty install list
     (§2.13). zypper is run again without those names (at most 3 reruns), and they are listed in
     `inputs.skippedUnknown`; `inputs.packages` keeps everything that was requested.
   - **Conflicting system supplements:** for Agama a supplement is only a weak dependency, so a
     conflict that names one of them is not reported. zypper is run again without the named
     ones (within the same 3 reruns), and `inputs.systemSupplements` lists only what the final
     run got.
   - The environment is `ZYPP_READONLY_HACK=1 ZYPP_LOGFILE=/dev/null LC_ALL=C.UTF-8`; a timeout
     kills zypper with SIGKILL, and an abort (Agama becomes busy) stops it as well.

5. Write `estimate-<id>.json` atomically, update `status.json`, and delete old estimates (§6.4).
6. **Known differences from Agama's real solution:** zypper sees only what the API exposes. The
   default Tumbleweed selection gives 836 packages against Agama's 877, all of them in the exact
   set (§2.13). Missing are:
   - resolvables that Agama's storage, boot loader, security and other services add internally
     (`btrfsprogs`, `snapper`, `sdbootutil`, `systemd-boot`, `efibootmgr`, …);
   - packages for the installation language: Agama requests the locale in memory
     (`select_locale`), while zypper uses the target's requested locales;
   - products of registration add-ons, the special handling of removed patterns, and the solver
     workaround for release packages.
     The page labels the result _"(estimate)"_ and explains the gap in a help popover (§8.5).

### 6.5 Robustness

- Every job is wrapped. Errors set `status.state = "error"` with a message, and the daemon keeps
  running and retries on the next change.
- The daemon never writes anything under `/run/agama/zypp`. The zypper child of §6.4.1 may
  rebuild the `@System` solv cache there, as Agama itself does (§2.8.3); this is one reason why
  it only runs while Agama is idle.
- Logs go to stdout/stderr (the journal). There is a `--debug` flag.

### 6.6 Loading the UI extension

The Agama web UI has no JavaScript extension point. Its `index.html` only loads optional
stylesheets (`assets/appearance/brand.css` and `assets/appearance/<product>.css`), and a
stylesheet cannot add an interactive section.

**The gateway adds a single script tag to the response** (§6a.3); no file is changed:

```html
<!-- agama-package-selector -->
<script defer src="packages/ui-extension.js"></script>
```

- The tag is inserted right before `</head>`. `defer` lets it run after parsing, independently of
  Agama's `<script type="module" src="./index.js">`. The relative path works because
  `index.html` is served at `/`.
- Only if `packages/ui-extension.js` is installed: without it the tag would only cause a 404 and a
  console error.
- It works with every Agama version that has a `</head>`, also after an update of its web UI package.
- Pages that are already open load the extension on their next reload (`Cache-Control: no-store`).
- Implementation: `packages/gateway/src/html.ts`. Until version 0.12 the daemon patched the file instead
  (§2.15).

### 6.7 Removing the bootstrap entry from the config (decision D6)

When the daemon was started by the bootstrap pre-script (§7.1), it removes that pre-script from
the Agama config, so that **exported profiles stay clean**. `bootstrap.sh` passes
`--remove-bootstrap-entry=agama-package-selector` (the script name) to the daemon. DUD
deployments add no entry and do not pass the flag.

- **Not done by the script itself:** the pre-script runs inside the `pre_scripts` task of a
  config apply. Changing the config from there would start a second apply while the first one is
  still running.
- **When:** after startup, as soon as Agama is idle (no tasks or progresses in `GET /api/status`,
  polled every second; the bootstrap's own config apply has finished), and again after every
  `TaskFinished{pre_scripts}` event, in case a profile re-adds the entry: every config apply runs
  the `pre_scripts` task, while Agama sends no `ConfigChanged` event for files and scripts
  (§2.14).
- **With the restart of §7.1** Agama is not idle before the restart, because the script is still
  running. The entry is removed after the profile was loaded again.
- **How:**
  1. `GET /api/config`.
  2. If `scripts.pre` has no entry with that `name`, stop.
  3. Remove the entry. If other `pre` scripts remain:
     `PATCH {"update":{"scripts":{"pre":[<remaining>]}}}`.
     If `scripts` becomes empty (no `pre`, `postPartitioning`, `post` or `init` left), a PATCH
     cannot remove the key (`null` is rejected, and `[]` leaves `"pre":[]`), so send `PUT` with
     the full config without `scripts`.
  4. Re-read the config to verify that the entry is gone. If something else added it again in
     the meantime, log a warning and retry from step 1, at most 3 attempts in all; then the
     entry stays and a warning is logged.
- **Side effects:**
  - Like any config change, this triggers one config apply (about 1.3 s).
  - The removed script does not run again, because its `.stdout` marker stays in
    `/run/agama/scripts/pre/`.
  - The daemon keeps running.
  - Scripts of the user (other names) are never touched.
- The result is logged, and `status.json` gets `bootstrapEntryRemoved: true`.
- Implemented in `packages/indexer/src/bootstrap-entry.ts`; measured in §2.14.

### 6.8 Releasing the data when the installation starts

The live system runs from RAM, and the installation needs that RAM more than the package list
does. Once the installation starts, nothing can change the software selection anymore, so the
daemon frees its data and its own memory.

- **Trigger:** the stage is no longer `configuring`, as seen in a `StageChanged` event, in
  `GET /api/status` after a WebSocket (re)connect, or in the 60 s poll. In practice this is the
  change to `installing`. Agama's server never moves from `installing`, `finished` or `failed`
  back to `configuring` (the only such transitions in the sources are in `agama-cli` test mocks),
  so there is no state to resume and the daemon does not wait for one.
- **Steps:**
  1. Abort the running job (a zypper child process gets `SIGTERM`) and drop the queue. No config
     changes (§6.7) are made after this point.
  2. Delete every generation directory and estimate file under `--out`, then `status.json` and
     `manifest.json`. This runs even if the exit in step 3 is never reached, so that a daemon
     started without `RuntimeDirectory=` (development, §7.3) frees the data too.
  3. Close the WebSocket and the REST API socket, and exit with status 0. systemd then removes
     `/run/agama-package-selector` (§6.1), and the daemon's own memory is freed. Because the exit
     is clean, `Restart=on-failure` does not start it again.
- **What stays:** the page files and `ui-extension.js` on the root. Deleting files on the root frees no RAM (§2.1), so the daemon leaves them
  alone. The page and the extension check the stage and show nothing that needs the data (§8.8,
  §8.9). Requests for data files get 503 from the gateway (§6a.3).
- **The gateway keeps running** until the reboot: the installer's web UI goes through it.
  It holds no data and needs about 28 MB (§9).
- **Expected savings:** the data (at most 60 MB by the §5 budget; about 24 MB for two Tumbleweed
  generations, §2.8.6) plus the daemon's own memory (≤ 40 MB anonymous when idle, §9). If a
  reindex was running, its child (up to about 210 MB) is stopped as well.
- **Within 5 s** of the stage change, `/run/agama-package-selector` is gone and the unit is
  inactive (§9).
- **Startup outside `configuring`** (for example a manual `systemctl start` during installation)
  exits at once in the same way (§6.1).

### 6.9 REST API of the daemon

The daemon serves HTTP on the unix socket
`/run/agama-package-selector/api.sock` (mode 0600, removed with the runtime directory). There is no
TCP port. The gateway maps `/api/extensions/package-selector/api/<path>` to `/<path>` of the socket.

| Request                                        | Response                                                                                     |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `GET /data/status.json`, `/data/manifest.json` | The files of §5.1 and §5.2                                                                   |
| `GET /data/<generation>/…`                     | Index, detail shards, patterns, product (§5.3–5.6)                                           |
| `GET /data/estimate-<id>.json`                 | Installation set (§5.7)                                                                      |
| Any other path                                 | 404                                                                                          |
| Any method except `GET` and `HEAD`             | 405. **The API is read-only.** The selection is changed through Agama's `PATCH /api/config`. |

- The files are streamed as they are: `Content-Type: application/json`, `Content-Encoding: gzip`,
  `X-Content-Type-Options: nosniff`. An error has an `application/problem+json` body, as in Agama.
- **`Cache-Control: no-store`**, like all files of Agama. The generation files never change and could be
  cached, but the kiosk browser would keep its cache on the live system's root, where RAM is never
  freed (§2.1).
- Paths are checked against a fixed pattern (letters, digits, `-`, `_`, single `/`, the suffix
  `.json`) before they are joined with the data directory. Everything else is 404.
- **The daemon does not check the login.** Only root can open the socket, and the gateway checks the
  login before it forwards a request (§6a.3).
- The server starts before the first reindex, so that `status.json` reports the progress.
- The data stays in files on tmpfs, not in the daemon's memory, so a restart needs no reindex (§6.1).
- Implementation: `packages/indexer/src/http-api.ts`.

---

## 6a. The gateway (`packages/gateway`)

A reverse proxy in front of Agama's web server. It is a separate program from the daemon, because
their needs are opposite: the daemon does heavy work at a low priority and exits when the
installation starts, while the gateway must always answer until the reboot.

### 6a.1 Units and ports

| Address                                                           | Listener | Used by                       |
| ----------------------------------------------------------------- | -------- | ----------------------------- |
| Ports 80 and 443, all addresses                                   | gateway  | everybody, also local clients |
| Ports 80 and 443, only `127.0.0.1` and `::1` with `inst.remote=0` | gateway  | everybody on the live system  |
| `127.0.0.1:9180`, HTTP and HTTPS                                  | Agama    | only the gateway              |

Agama and the gateway never use the same port, so the order in which they start does not decide who gets
an address, and it does not matter which address a client tries first.

- **`agama-package-selector-gateway.socket`** holds the ports. systemd owns the sockets, so local and
  remote connections wait during a restart of the gateway instead of being refused.
  - Remote access: `ListenStream=80` and `443`, for IPv6 and IPv4, or IPv4 only if there is no IPv6.
  - With `inst.remote=0`: `127.0.0.1` and, if it exists, `[::1]`.
  - The gateway uses the first half of the sockets for HTTP and the second half for HTTPS, so the setup
    writes the addresses for port 80 first and then the same ones for port 443.
- **`agama-package-selector-gateway.service`** runs `gateway.mjs` with these sockets (`listen({ fd })`):
  - `After=agama-web-server.service`: Agama has created its certificate when the gateway starts. Earlier
    connections wait in the socket.
  - **`Restart=always` without a limit** (`StartLimitIntervalSec=0` in both units, and
    `TriggerLimitIntervalSec=0` in the socket unit): systemd never gives up and never closes the sockets.
    `RestartSec=300ms` is constant. A growing delay (`RestartSteps=`) was tried and rejected, because
    systemd never resets its counter while the unit is up: the fifth crash in a session already took 2.5 s,
    however long ago the others were (§2.18).
  - `--max-semi-space-size=4 --max-old-space-size=64`, no `Nice=`, `OOMScoreAdjust=-500`: the installer
    depends on it.
  - Hardened: `CapabilityBoundingSet=` (none; systemd opens the ports), `NoNewPrivileges=yes`,
    `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`, and `InaccessiblePaths=/run/agama`, which
    hides the API token. It runs as root, because Agama's key is readable only by root.
- **Certificate:** `/etc/agama.d/ssl/{cert,key}.pem`, TLS 1.3 only, like Agama.
- **Port 9180** is a constant. It is outside the range of ports the kernel assigns to outgoing connections
  (32768–60999), and nothing in the live image uses it. 8080 was not chosen, because scripts of users
  often do.

### 6a.2 Setup

`gateway-setup.sh` is used by all deployments: at boot by the boot-options unit (§7.2, `--boot`), and by
`bootstrap.sh` (§7.1) and the development deployment (§7.3) with `--restart`. If the drop-in exists already,
it does nothing. It changes only files in `/run`; **no file
of Agama is modified**, only the way its web server is started.

1. **Checks.** If one fails, the reason is logged, nothing is changed and Agama runs as usual, without the
   extension:
   - `gateway.mjs --check` succeeds: it needs Node 24 or newer, loads the whole program and answers one
     request on a temporary unix socket. A broken gateway is therefore found before Agama is moved;
   - nothing listens on port 9180 (`/proc/net/tcp` and `tcp6`);
   - the addresses in the `ExecStart=` line of the installed `agama-web-server.service` can be replaced
     (step 4), and no `:80` or `:443` is left in the line.
2. **The service unit** is copied to `/run/systemd/system/`, unless the RPM installed it.
3. **The socket unit** is written, for all addresses or only for the loopback interface. The check
   for `inst.remote=0` in `agama.conf` is the same as in Agama's own unit. `agama.conf` is not changed for
   this, so the console still shows the right addresses.
4. **The drop-in** for `agama-web-server.service` is written:

   ```ini
   [Unit]
   Wants=agama-package-selector-gateway.socket agama-package-selector-gateway.service
   After=agama-package-selector-gateway.socket

   [Service]
   ExecStart=
   ExecStart=<the installed line, with every addr='…' replaced by addr='--address 127.0.0.1:9180'>
   ```

   The line is taken from the installed unit, not from a copy of ours, because it differs between Agama
   versions and contains other options (`inst.cors`). `After=` is needed for the restart: systemd stops the
   old web server, which still holds ports 80 and 443, before it opens the sockets.

5. `systemctl daemon-reload`. If this or a write fails, the files are removed again.
6. **The start.** With `--boot`: `systemctl start --no-block` for the gateway's socket and service, because
   Agama's web server is already waiting in the same transaction (§2.17). With `--restart`: the transient
   unit `agama-package-selector-switch` (`systemd-run`, because the restart ends every process that Agama
   started)
   - runs `systemctl restart agama-web-server.service`, which also starts the gateway, and
   - then stops the Firefox of the kiosk session, if there is one. The kiosk script starts it again with
     the new token (§2.17).

The gateway's units are **not enabled by themselves**. Only the drop-in starts them, so either both the
ports of Agama and the gateway are changed, or nothing is. There is no option to turn the gateway off:
whoever does not want it does not install the extension.

**Possible later simplification:** if Agama's unit read the addresses from its `EnvironmentFile`
(`/run/agama/environment.conf`), step 4 would not have to edit the command line. This is a small change
in Agama, but not needed, and older versions would still need the drop-in.

### 6a.3 Requests

| Request                                  | Handling                                                                                       |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Plain HTTP from another machine          | 308 to `https://`, like Agama. Agama cannot do it, because it sees only local connections now. |
| `/api/extensions/package-selector/api/…` | Login check, then forwarded to the daemon's socket (§6.9)                                      |
| `GET /`, `/index.html`                   | Forwarded; the script tag of the UI extension (§6.6) is added before `</head>`                 |
| WebSocket upgrade (any path)             | Request line and headers are sent unchanged, then the bytes are copied in both directions      |
| Everything else                          | Forwarded and streamed in both directions, with no size limit and no time limit of its own     |

- **Login check:** `GET /api/auth` at Agama with the `Cookie` and `Authorization` headers of the
  request. Only 200 lets it pass; 401 is returned to the client. The result is not cached. The two
  headers are **not** forwarded to the daemon.
- **Daemon not running:** 503, after the login check.
- **Agama** is always reached at `http://127.0.0.1:9180`. Every request uses a new connection: a reused one can
  be closed by Agama at the wrong moment, and the difference is 0.3 ms (§2.17).
- **Agama not reachable:** a refused connection is tried again for up to 3 s, which is safe for every
  method because nothing was sent. Then the answer is 502. This also covers `agama-autoinstall`,
  which starts at the same time as the gateway. A request that fails after it was sent is never
  repeated.
- **`Host` and `Origin` are kept** (§2.6b).
- **Changed HTML response:** Agama is asked for an uncompressed response and without the conditional
  headers; `Content-Length` is corrected. Any response except a 200 with `</head>` is passed on as it is.
  If `packages/ui-extension.js` is not installed, no tag is added.
- **Logging:** starts, stops and errors only. Headers, bodies and query strings are never logged,
  because they contain passwords and tokens (`/login?token=…`).

### 6a.4 Paths

`/api/extensions/<id>/api/…` is the path proposed for Agama itself in `extending.md`. Agama does not
use `/api/extensions/` now. The prefix, the socket and the script tag are constants in one file of
the gateway; it knows nothing else about the package selector. A gateway shared by several extensions
is not a goal.

### 6a.5 Not done by the gateway

It does not cache, does not change API requests or responses of Agama, does not know the API token
and has no login of its own.

### 6a.6 Failures

| Failure                      | Result                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup not possible (§6a.2)   | Agama runs on its usual ports, without the extension                                                                                                                                                                                                                                                             |
| Crash                        | Restarted after 0.3 s. New connections wait (at most 0.55 s in the tests, §2.18). Requests in progress and WebSockets are cut; the UIs reconnect.                                                                                                                                                                |
| Fails at every start         | Not expected after the check of §6a.2. systemd keeps trying, and connections wait (tested for 25 s, §2.17). The installer cannot be reached until the cause is fixed on the console or over SSH, or the drop-in and the socket unit are removed and Agama's web server is restarted (this resets the installer). |
| Hangs without exiting        | **Not detected**; systemd only sees that a process ends. `systemctl restart agama-package-selector-gateway.service` helps. A systemd watchdog was not chosen: Node has no built-in support for it, and it could kill a healthy gateway while the installation keeps the system busy.                             |
| Daemon stopped               | Only the extension's API answers 503                                                                                                                                                                                                                                                                             |
| Agama's web server restarted | 502 until it is back                                                                                                                                                                                                                                                                                             |

**Unattended installations go through the gateway**, because `agama-autoinstall` uses `http://localhost`.
It ends when a single request fails. A crash between two requests does no harm, because the next
connection waits. A crash during a request, or a gateway that does not come back, can stop the
installation. The gateway is therefore kept small. An unattended installation has no use for the
extension, so it should not be installed there.

---

## 7. Deployment and injection

Boot options are acceptable, so the **DUD (§7.2) is the preferred deployment**. The bootstrap
pre-script (§7.1) is for setups where the boot command line cannot be changed (for example
profile-only automation); it has to restart Agama's web server.

Releases are published as **GitHub releases** of
[`lslezak/agama-package-selector`](https://github.com/lslezak/agama-package-selector) (§7.4).
For networks without internet access, the same files can be built and hosted locally (§7.5).

Recommended boot command line (latest release, from GitHub Pages, §7.4):

```
inst.dud=https://lslezak.github.io/agama-package-selector/aps.rpm
```

The same file is `…/releases/latest/download/agama-package-selector.rpm` of the GitHub release,
which is twice as long to type. To pin a version, use
`https://github.com/lslezak/agama-package-selector/releases/download/v<version>/agama-package-selector.rpm`.
The RPM turns on Agama's solver testcase (`inst.solver_testcase=1`) for the exact installation
set (§6.4, D11); boot with `inst.solver_testcase=0` to keep it off. If Agama does not save the
testcase, the daemon falls back to the zypper estimate automatically. The RPM does not change the
remote access to the installer; boot with `inst.remote=0` to turn it off (§10, D15).

### 7.1 Bootstrap pre-script (when boot options cannot be used)

**The script restarts Agama's web server**, because the gateway must start before it (§2.17). Users
must know the consequences, so `README.md` and the release page list them:

- **The configuration is lost.** With `inst.auto` Agama loads the profile again by itself. With
  `agama config load`, the web UI or `curl`, the command can fail with "Unauthorized" or a closed
  connection, and **the profile has to be loaded a second time**. The snippet should therefore be loaded
  first, before anything is configured.
- **Everybody has to log in again**, except in the browser of the live system, which is restarted and
  logged in automatically.
- Pre-scripts that have already run are not repeated; the remaining ones run when the profile is loaded
  again.
- Remote access stays as it was (§10).

The profile snippet. It can be merged into any profile, or PATCHed with
`agama config edit/load`, or with `curl`:

```json
{
  "scripts": {
    "pre": [
      {
        "name": "agama-package-selector",
        "url": "https://github.com/lslezak/agama-package-selector/releases/latest/download/bootstrap.sh"
      }
    ]
  }
}
```

`bootstrap.sh` (POSIX sh) is generated at build time. It embeds the tarball URL of the same
release (`…/releases/download/v<version>/agama-package-selector.tar.zst`, or the local base URL
of §7.5) and the tarball's SHA-256. Even when it is fetched through `latest`, it therefore always
installs the matching tarball. It runs these steps:

1. If `systemctl is-active agama-package-selector` → print "already running" and `exit 0`. If
   the DUD RPM installed the static unit (§7.2), `systemctl start` it instead of installing
   anything.
2. Download the tarball into a temporary directory: `curl --fail --location --max-time 60` for
   `http(s)://` URLs, `agama download` for the other schemes (`usb:`, `label:`, `tftp:`, …).
   Verify the SHA-256; on a mismatch nothing is installed.
3. Remove the old `/usr/share/agama/web_ui/packages/` and `/usr/lib/agama-package-selector/`,
   then extract the tarball to `/` (`tar --zstd -x --no-overwrite-dir --no-same-owner
--touch`): the page, and the daemon, the gateway and their unit files in `/usr/lib/agama-package-selector/`.
   The unit file is not placed in `/usr/lib/systemd/system/`, because `systemd-run` cannot
   create a transient unit of the same name as a unit file. The tarball is extracted to the
   root once; nothing the daemon generates is written there (§5).
4. `systemd-run …` (§6.1), with `--remove-bootstrap-entry=agama-package-selector` added to the
   daemon's arguments (§6.7). The command is generated at build time from the `[Service]`
   section of `deploy/agama-package-selector.service` (`scripts/lib/unit.mjs`), so the unit file,
   the bootstrap and the development deployment cannot drift apart. The daemon reconnects after the
   restart below; it reads the new token.
5. Print the URL `https://<host>/packages/`.
6. **Place the gateway:** run `boot-options.sh`, which adds `inst.solver_testcase=1` to `agama.conf`
   unless the option is there (§6.4), and `gateway-setup.sh --restart` (§6a.2). If its checks fail, continue
   with step 7. Otherwise the script sleeps for up to 60 s and is killed by the restart. **It must not return
   earlier:** as long as it runs, Agama is busy, and `agama-autoinstall` cannot start the installation.
   There is no restart loop, because Agama does not run a script again whose `.stdout` file exists, and
   step 1 ends the script when the daemon is already running.

7. **Always `exit 0`.** A failure is only logged to stdout, because a non-zero exit would open a
   blocking retry question in the Agama UI (§2.7). The output can be found in
   `/run/agama/scripts/pre/agama-package-selector.{stdout,stderr}`. Agama runs a pre-script only
   once: it skips one whose `.stdout` file exists (`agama-files/src/runner.rs`), so loading the
   profile again after a failure does nothing. The failure message says to remove that file
   first. Without `--base-url`, `npm run release` warns unless it builds the clean release tag,
   because the snippets then point to the GitHub release, whose tarball would not match the
   SHA-256 of a local build (§7.4).

Total runtime should stay under 2 s on a LAN, since the script blocks the config pipeline once. The restart adds about 3 s (§2.17).

There is also an inline variant, `profile-snippet-inline.json` (`content` instead of `url`),
for air-gapped setups where the tarball is fetched from `usb:` or `label:` URLs.

`agama config load <url>` sends the snippet as a `PATCH`, which replaces an existing
`scripts.pre` list (arrays are not merged); profiles with pre-scripts of their own merge the
entry instead.

The test hook `APS_BOOTSTRAP_ROOT` makes the script install below another directory (the
packaging tests run it with stubbed `systemctl`, `curl` and `systemd-run`, §14).

**The entry does not stay in the config.** Once Agama is idle, the daemon removes it (§6.7), so
profiles exported later (`agama config show`, the UI's profile download) do not contain it. The
script name `agama-package-selector` is fixed, because the daemon identifies the entry by it.

### 7.2 DUD RPM (preferred, boot-time)

`agama-package-selector.rpm` (noarch) contains:

- the page, in `/usr/share/agama/web_ui/packages/`, including `ui-extension.js` (§8.9);
- `/usr/lib/agama-package-selector/indexer.mjs`, and `gateway.mjs` with `gateway-setup.sh` (§6a);
- `agama-package-selector-gateway.service` (§6a.1), without a `.wants/` symlink;
- the static unit `/usr/lib/systemd/system/agama-package-selector.service`
  (`After=agama-web-server.service`; the same properties as §6.1, including
  `RuntimeDirectory=agama-package-selector` and `RuntimeDirectoryPreserve=restart`);
- the symlink `/usr/lib/systemd/system/multi-user.target.wants/agama-package-selector.service`;
- the oneshot unit `/usr/lib/systemd/system/agama-package-selector-boot-options.service` with its
  `multi-user.target.wants/` symlink and `/usr/lib/agama-package-selector/boot-options.sh`,
  which add `inst.solver_testcase=1` (§6.4, D11) to Agama's boot
  options before Agama starts, unless the option was given at boot. It then runs `gateway-setup.sh`
  (§6a.2). Agama starts only once, so nothing is lost here.

How the DUD mechanism treats it (`live/live-root/usr/lib/dracut/modules.d/99agama-dud/agama-dud-apply.sh`):

- The file is fetched with `agama download`, which uses curl with redirects enabled, so GitHub's
  redirects to its asset CDN work.
- `file` detects an RPM, and the payload is unpacked with `rpm2cpio | cpio`.
- The files are copied into the root with `cp -a` before the switch to the real root.
  **Scriptlets do not run**, which is why the `.wants/` symlinks are shipped as files. systemd
  then starts the units at boot.
- Remote DUD URLs turn on network setup in the initrd (`rd.neednet=1`, DHCP unless `ip=` is
  given).
- `inst.dud_insecure=1` disables certificate checks, for internal HTTPS servers with private
  certificates.

The config is left untouched; nothing is added to the profile. The RPM declares
`Requires: nodejs >= 24` for regular installs (the `nodejs26` package provides `nodejs =
26.x`; there is no `nodejs(engine)` provide); DUD ignores dependencies, so the daemon checks the
version itself (§6.1). The spec disables the automatic dependency generators and the
`__os_install_post` scripts, so the payload is exactly the staging tree. `systemctl is-enabled`
reports the unit as `disabled`, because it only looks at links in `/etc`; the vendor `.wants/`
link starts it all the same (§2.14).

### 7.3 Development deployment

`npm run deploy -- --host 192.168.1.117` (`scripts/deploy-dev.mjs`) builds everything, then
streams tarballs over `ssh root@<host>`: the page and `ui-extension.js` into `web_ui/packages/`,
and the daemon and the gateway into `/usr/lib/agama-package-selector/`. It then stops the unit and starts it
again with the §6.1 `systemd-run` command (generated from the unit file, §7.1), or restarts the
static unit if the DUD RPM installed one. `--no-build` skips the build, `--port` sets the SSH port of
a VM behind a port forwarding (`AGAMA_HOST` and `AGAMA_SSH_PORT` in the environment work, too). Every deploy rewrites files on the root, and that RAM is not freed
until a reboot (§2.1), so reboot the test VM before memory measurements.

**The first deployment to a VM** also sets up the gateway and restarts Agama's web server like
`bootstrap.sh`, which **resets the installer**; the command says so. Later deployments find the drop-in and
restart only the daemon and the gateway.

`npm run dev` starts the Vite dev server with a proxy for `/api` (including `ws: true`) to
`https://$AGAMA_HOST` (`secure: false`). The data is below `/api` too.

### 7.4 Release build and GitHub releases

Every release has the same set of assets. The file names carry no version, so that the
`releases/latest/download/<file>` URLs stay stable:

| Asset                            | Content                                                                                                  |
| -------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `agama-package-selector.rpm`     | DUD / installable RPM (§7.2)                                                                             |
| `agama-package-selector.tar.zst` | Page + `ui-extension.js` + `indexer.mjs` + gateway + unit files (for `bootstrap.sh` and manual installs) |
| `bootstrap.sh`                   | Pre-script (§7.1) with the tarball URL and SHA-256 of this release embedded                              |
| `profile-snippet.json`           | The `scripts.pre` snippet pointing to this release's `bootstrap.sh`                                      |
| `profile-snippet-inline.json`    | The same snippet with the script itself as `content` (air-gapped setups, §7.1)                           |
| `SHA256SUMS`                     | Checksums of all the assets above                                                                        |

`npm run release -- [--base-url <url>] [--version <x.y.z>] [--no-rpm] [--skip-checks]`
(`scripts/release.mjs`, after `npm ci`) builds them into `dist/release/`:

1. Lint and unit tests (unless `--skip-checks`), then `npm run build` (web: Vite + `.gz`
   siblings; indexer, gateway and ui-extension: esbuild). The version in `package.json` must match the workspaces' and
   `--version`.
2. Assemble the staging tree `dist/release-staging/`: `usr/share/agama/web_ui/packages/…` (with
   `ui-extension.js`) and `usr/lib/agama-package-selector/` (`indexer.mjs`, `gateway.mjs` and `gateway-setup.sh`, the unit files, `boot-options.sh`,
   `LICENSE`, `THIRD-PARTY-NOTICES.txt`). Create `agama-package-selector.tar.zst` from it:
   sorted, numeric root ownership, the commit time as mtime (`SOURCE_DATE_EPOCH`), compressed
   with Node's zstd, so the tarball is reproducible.
3. Generate `bootstrap.sh` and the profile snippets from `deploy/*.in`
   (`scripts/lib/assets.mjs`), using `--base-url`. The default base URL is
   `<repository>/releases/download/v<version>/`.
4. Build the RPM with `rpmbuild -bb deploy/agama-package-selector.spec`. The spec only repackages
   the staging tree and adds the unit in `/usr/lib/systemd/system/` with its `.wants/` symlink:
   there is no npm and no network access inside rpmbuild, and `BuildArch: noarch`. `rpmbuild`
   (package `rpm-build`) must be installed. Otherwise use `deploy/build-rpm-container.sh`, which
   runs the step in a `registry.opensuse.org/opensuse/tumbleweed` container with podman or
   docker, or pass `--no-rpm`.
5. Write `SHA256SUMS`.

**Forks:** no project address is fixed in the build. `<repository>` is found out by
`projectUrl()` in `scripts/lib/project-url.mjs`: the repository of the GitHub workflow
(`GITHUB_REPOSITORY`), else the git remote `origin`, else the original project. It is used for the
default base URL, the `Documentation=` of the unit files (`@REPO_URL@`), the `URL` of the RPM
(`_aps_url`), the link in the page (§8.5) and the GitHub Pages landing page. `pagesUrl()` derives
the address of the Pages site from it (`https://<owner>.github.io/<repo>/`); for a repository that
is not on github.com no site is built. Only the documents (`README.md`, `deploy/*.md` and this one)
name the original project's addresses.

**GitHub Actions** (`.github/workflows/`):

- `ci.yml` (push to `main`, pull request): lint, unit and component tests, build, a reindex with
  `indexer --once` (`bench/reindex.mjs --fixture`) of the current Tumbleweed OSS metadata
  downloaded from `download.opensuse.org`, and a release build without the RPM. The `sources/repodata/`
  fixture is not in git; the tests that need it are skipped (§14).
- `release.yml` (tag `v*`): runs `npm run release -- --version ${tag#v}` in a
  `opensuse/tumbleweed` container job (`rpm-build`, `nodejs-default`, `npm-default`, `gh` from the
  distribution), then creates the GitHub release with `gh release create` and uploads the assets.
  The tag version must match `package.json`, otherwise the job fails. A tag with a `-`
  (`v1.2.0-rc1`) is published as a prerelease.
- **GitHub Pages** (`https://lslezak.github.io/agama-package-selector/`), for a URL that is short
  enough to type at the boot prompt: the release build also writes `dist/pages/` (only for GitHub
  release builds, without `--base-url`), and the `pages` job of `release.yml` deploys it with
  `actions/upload-pages-artifact` and `actions/deploy-pages` after the release was created. It
  holds the latest final release only (prereleases are skipped, like `releases/latest`):

  | File           | Content                                                                      |
  | -------------- | ---------------------------------------------------------------------------- |
  | `aps.rpm`      | `agama-package-selector.rpm`                                                 |
  | `profile.json` | `profile-snippet.json` (it points to the release's versioned `bootstrap.sh`) |
  | `index.html`   | The boot option and the profile command (`deploy/pages-index.html.in`)       |

  One-time repository settings: Pages source "GitHub Actions", and a `v*` tag rule for the
  `github-pages` environment, which by default only allows the default branch
  (`deploy/RELEASING.md`). GitHub Pages caches files for up to 10 minutes, so a new release can
  take that long to appear there.

- The e2e tests against a real Agama VM (§14) are not run in CI. They are part of the manual
  release checklist in `deploy/RELEASING.md`.
- **`npm run new-release <x.y.z>`** (`scripts/new-release.mjs`) starts a release: it checks the
  version (newer than the current one, no such tag yet) and the repository (`main`, clean, not
  behind `origin`), runs lint and the tests, sets the version in all package files, commits, creates
  the signed tag and pushes the branch and the tag atomically. A failure before the push undoes
  the local changes.

### 7.5 Hosting in a local network

For installer machines without internet access, or for testing unreleased builds. The steps are
documented in `deploy/LOCAL-HOSTING.md`:

1. **Build** on any machine with Node ≥ 24 (and, for the RPM, `rpm-build` or podman/docker):

   ```sh
   git clone https://github.com/lslezak/agama-package-selector.git
   cd agama-package-selector
   npm ci
   npm run release -- --base-url http://<lan-host>:8080/
   ```

   The base URL is only embedded into `bootstrap.sh` and `profile-snippet.json`. The RPM does not
   depend on it. To avoid building, download the assets of a GitHub release on a machine with
   internet access and use them unchanged for DUD. `bootstrap.sh` has to be rebuilt for the local
   URL.

2. **Serve `dist/release/`** with any static HTTP(S) server reachable from the installer:
   - ad hoc: `python3 -m http.server 8080 --directory dist/release` or
     `npx serve -l 8080 dist/release`. These run on the build machine; the live system needs no
     Python.
   - permanent: copy the files into the docroot of an existing nginx or Apache server.
   - an existing PXE/TFTP server: `agama download` supports `tftp://`.

3. **Boot** the installer with:

   ```
   inst.dud=http://<lan-host>:8080/agama-package-selector.rpm
   ```

   Use `inst.dud_insecure=1` with HTTPS servers whose certificate is not trusted by the
   installation medium.

4. **Fully offline:** put `agama-package-selector.rpm` on a USB stick, or on a disk with a
   filesystem label, and use `inst.dud=usb:///agama-package-selector.rpm` or
   `inst.dud=label://<LABEL>/agama-package-selector.rpm` (the YaST URL schemes of
   `agama-transfer`).

5. **Verify**: open `https://<installer>/packages/`, or check
   `systemctl status agama-package-selector` on the installer.

---

## 8. Web UI (`packages/web`)

### 8.1 Stack

- TypeScript 5 in strict mode, React 18.3, `@patternfly/react-core`, `react-table` and
  `react-icons` 6.7.0.
- Vite build with `base: "./"`, so the page works under `/packages/`. A post-build step writes
  `.gz` siblings.
- `@tanstack/react-query` for REST state; WebSocket events invalidate the queries, as in the
  Agama UI. `@tanstack/react-virtual` for row virtualization with PF composable `Table`
  components.
- A Web Worker for search and filtering, written in plain TS.
- No router library. The view state (query, filters, selected package) lives in `location.hash`.
- Tooling: ESLint (typescript-eslint, react-hooks), Prettier (print width 120), Vitest with
  jsdom and React Testing Library, and `puppeteer-core` driving the Firefox of the Agama live
  image for the browser checks (§14; Playwright cannot drive a stock Firefox, §2.10).
- If a Web Worker cannot be created, the same search code runs in the page (`InlineWorker`,
  same protocol); the component tests use it too.

### 8.2 Startup flow

```
GET /api/auth ── 401 ──► LoginPage (PF LoginForm, POST /api/auth) ──► retry
      │ 200
      ▼
open WS /api/ws  +  GET /api/status, /api/config, /api/proposal, /api/issues, /api/system
      │
      ├─ stage ≠ configuring ──► "Not available during installation" notice; no data is loaded
      ▼
GET data/status.json ── 404, 503 ──► "Package data service is not running" (+ how to start it)
      │
      ├─ state indexing/starting/waiting-for-repos ──► progress banner; poll every 1 s
      ▼
GET manifest.json ──► GET <generation>/index.json ──► build row model ──► send to worker ──► render
```

The data URL is described in §4.2. A 401 from a data file is handled like any other 401 (§8.8).

**Compatibility checks** at startup:

- The Agama API must answer with `x-api-version: 2`. Otherwise the page shows "Unsupported Agama
  version" and stops; the extension's summary (§8.9) stays hidden.
- `status.json`, `manifest.json` and the data files must have a `formatVersion` the page
  supports. Otherwise a banner says "The package data service is newer/older than this page",
  with a reload button.
- The page build embeds its version. If `status.daemonVersion` differs (for example after an
  update while a tab was open), the page shows a non-blocking "Reload to update" banner.

### 8.3 Row model

- **One row per package name.** Variants (the same name in other repos, archs or editions) are
  folded in. Each row shows the _best_ variant: lowest repo priority number first, then the
  highest edition (compared with a TypeScript port of `rpmvercmp`), then the system arch over
  `noarch`.
- The model is built once per generation in typed-array-friendly form: `rowFirstVariant:
Uint32Array`, `rowVariantCount: Uint16Array`, plus per-row strings kept in the index arrays.
  About 53k rows.
- Per-row state comes from small sets, kept apart from the large data so that a state change
  never rebuilds the model:

  | State                                     | Source                                                                            |
  | ----------------------------------------- | --------------------------------------------------------------------------------- |
  | `selectedByUser`                          | `config.software.packages`                                                        |
  | `pendingAdd` / `pendingRemove`            | local draft (§8.6)                                                                |
  | `productMandatory` / `productOptional`    | product file (§5.6)                                                               |
  | `inSelectedPattern` (requires/recommends) | patterns.json + `proposal.software.patterns` in `user`/`auto` state               |
  | `willInstall`                             | installation-set file (§5.7); its `source` decides the label (exact or estimated) |
  | `unavailable`                             | in the config, but not in the index                                               |

### 8.4 Search and filtering (Web Worker)

- At load time the worker receives the name column, the summary column and the per-row flag and
  repo arrays (structured clone, once per generation). It precomputes lowercase haystacks.
- The query is split into whitespace-separated tokens, which are ANDed. Each token matches a
  substring of the name or the summary. Syntax: `name:foo` restricts a token to the name,
  `"exact"` asks for an exact name, and `*`/`?` are glob characters (name only).
- **Ranking**: exact name, then name prefix, then name substring, then summary only. With several
  tokens, a row gets the best rank of any of its tokens (all of them must match). A glob match
  ranks as a name substring. Within a rank, rows are sorted by name, ignoring the case.
- **Other sort orders**, in both directions: selection (by the user, automatic, none), name, install size and labels
  (rows with the same labels together, in the order of the labels in the column). Equal rows are
  sorted by name. The selection and label orders ignore new pending changes until the query or
  the applied state changes, so that a package does not jump away when it is (de)selected.
- The repository filter matches a row if **any** of its variants matches.
- Filters, applied as bitmask and set checks in the same pass:
  - Status: manually selected / automatically selected / pending changes / default package (of the
    product), ORed.
  - Repository (multi-select).
  - Pattern: the package of pattern X and the packages it requires or recommends. Only visible patterns (§5.5) are offered.
  - Label: the kind labels of §8.5 (product, pattern, application, …, multi-lib), ORed. "Default"
    and the pending labels have their options in the status filter, "In pattern" has none. No package is
    hidden by default.
- Protocol: `{seq, query, filters, sort}` → `{seq, rows: Uint32Array (transferred), total}`. Stale
  `seq` responses are dropped, and the input is debounced by 80 ms.
- **Budget: ≤ 50 ms p95 per query over 60k rows** on the VM's Firefox; the M2 benchmark gate
  checks this. A worst-case summary search over 53k strings is expected to take a few
  milliseconds.

### 8.5 Layout (PatternFly)

```
┌ Header: logo · product name / Installation › Software › Extension: Package selection                 ┐
├ Alerts: Agama software issues (PF Alert, expandable) · data-status banner                    ┤
├ Summary bar: 12 packages manually selected, 1,402 packages selected in total / 3.14 GiB      ┤
├ Toolbar: [SearchInput……………] [Status ▾] [Repository ▾] [Pattern ▾] [Label ▾]            ┤
│          chips of active filters · "Showing 1,234 of 53,330 packages"                       │
├──────────────────────────────────────────────┬─────────────────────────────────────────────┤
│ Virtualized Table (sticky header)            │ Drawer panel (details of focused package):  │
│ ☐ │ Name │ Summary │ Version │ Size │ Labels │  name, summary, versions table (repo/arch/   │
│ ☑ │ htop │ An Interactive … │ 3.5.3 │ 619 KiB │ │  edition/size), description, URL, license, │
│   │      │                  │       │ [Default] │  patterns, requires/recommends (expand),  │
│ … about 40 rows rendered of 53k               │  [Select for installation] button          │
├──────────────────────────────────────────────┴─────────────────────────────────────────────┤
│ Footer action bar (visible when the draft is non-empty): "+5 −1 changes" [Review] [Discard] [Apply] │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

- A **notice** (a modal, `UnofficialNotice.tsx`) tells that this is an unofficial extension, lists
  the limitations that matter to users (§11 items 1, 2, 3 and 8), says that all traffic of the
  installer passes through the extension and that it collects no data and sends nothing outside
  Agama (§10), and links to the project page.
  It is shown once per browser session: closing it sets `aps-notice-seen` in `sessionStorage`, so
  a reload does not show it again, a new tab does. The address of the project is put in by the
  build (`scripts/lib/project-url.mjs`), so that forks link to themselves: the repository of the
  GitHub workflow (`GITHUB_REPOSITORY`), else the git remote `origin`, else the original project.
- The header looks like Agama's: the product logo (`assets/logos/<icon>` of Agama, the `-dark`
  variant on the dark theme when there is one), the product name and below it the breadcrumbs
  "Installation" (`/#/`) › "Software" (`/#/software`) › "Extension: Package selection" (the `h1`).
  Without a product only the last item is shown. Then follows a "Connection lost" label while the
  WebSocket is down. It is a plain bar; the PF `Masthead` layout
  overlapped the title and the label.
- Repositories without a name of their own are shown by their shortened URL (§2.10).
- The table keeps its columns in narrow windows and scrolls sideways (no stacked layout).
- Rows have a fixed height (`isCompact`; 36 px) with an overscan of 10. `aria-rowcount` and
  `aria-rowindex` are set on the virtualized rows. Navigation works with the arrow keys, Space
  toggles a row, and Enter shows or hides the details.
- A tooltip shows the full text of a cut-off name or summary. It closes when the list is
  scrolled, otherwise it would follow its cell over the sticky header.
- Clicking a table header (selection, name, size or labels) sorts by it, a second click reverses
  the order and a third one returns to the best match. The first click shows the selected, the
  largest or the labelled packages first. Without a query the best match is the name order, and
  the Name header is marked as sorted. The order is kept in the location hash (`sort=size-desc`).
- A checkbox column toggles the selection of a row. The checkboxes are shown as package status icons
  (`src/icons/`, `*-dark.svg` on the dark theme): not selected, selected by the user (the applied
  list with the draft on top; a solid green box), and installed automatically (a green check mark in
  a frame). The last one means the installation set (§5.7); without a set, the packages of the
  product and of the selected patterns. It is not a checked checkbox: a click adds the package to
  the user's selection. Clicking elsewhere in a row shows the details of the package (a second click
  on the same row hides them), where a button ("Select for installation", "Remove from
  selection", "Undo the addition/removal") does the same. The details also say when a package is
  installed anyway because of the product or a selected pattern (§11.1), so deselecting it does not
  remove it.
- The summary bar shows one text with two links: "N packages manually selected, X packages selected
  in total / Y GiB". The first link sets the Status filter to "Manually selected"; it is omitted
  when nothing is selected. The second one is the installation set with Agama's used space (below).
  Then follows "M pending changes". Agama's software issues are shown in an expandable warning above.
- The **footer action bar** appears when the draft is not empty, while an apply runs, or after
  an apply failed: "2 changes (+1 −1)" [Review] [Discard] [Apply]. While applying it shows
  the current software progress step; a failure is shown there as an error alert
  with "Retry". A finished apply shows the toast "Selection applied" (or a warning when the
  proposal did not finish within the timeout).
- While an apply runs, a half-transparent **overlay** with a spinner and "Applying the changes…" covers the
  package table: the selection cannot be changed then (§8.6). The filters, the details and the footer stay
  visible.
- The same overlay is shown while **any other software job** of the installer runs, for example after a change
  of the product, the patterns or the repositories in Agama's own UI. Its text is "The installer is updating
  the software proposal: <step>". Selecting, "Review", "Discard" and "Apply" are disabled then; an apply would
  otherwise take the end of that job for its own.
  - A job runs when `GET /api/status` lists a progress or a task (also a queued one) of the `software` scope,
    the same rule as Agama's own `is_software_available`. Every config change queues such a task, so the
    overlay also appears for other changes, for example of the storage.
  - The cached status follows the `Progress*` and `Task*` events. It is fetched again when a software progress
    or task finishes, and every 2 s while a job runs, so a missed event cannot leave the list locked.
- The **Review** modal lists the pending additions and removals with their summaries and an
  "Undo" per entry. Names that are not in the index are shown with a red "Not found" label.
- A "Manually selected" quick view (opened by "Manage my selection" in the warning about unavailable
  names) lists the whole `software.packages` list plus the pending additions, unknown names
  included, with "Remove"/"Undo" per entry and the pending labels.
- The Status filter has the options "Manually selected", "Automatically selected" (both like the
  icons), "Pending changes" and "Default packages".
- Labels: `Pending add`/`Pending remove` (orange, outlined), `Default` (grey, outlined, a package of
  the product), `In pattern: kde` (grey, outlined, a package of a selected pattern), `Not found`
  (red). There is no label for selected and automatically installed packages: the icon shows that.
- Labels for the kind of a package (after the others, whatever is selected): `Product: openSUSE`,
  `Pattern: kde`, `Application` (a desktop application), `Hardware`, `Localization`, `Development`
  (`-devel`, also inside the name, like `glibc-devel-32bit`), `Debug` (`-debuginfo`,
  `-debugsource`), `Documentation` (`-doc`, `-docs`, `-doc-html`, `-doc-pdf`) and `Multi-lib`
  (`-32bit`, `-64bit`), see §5.3. Each kind has its own color (filled; `KIND_COLOR` in
  `kind-label.ts`), and the Label filter shows its options as labels in the same colors. Pattern
  packages have no `Development` and `Multi-lib` labels. Hardware packages declare their devices
  with `Supplements: modalias(…)`: in Tumbleweed 115 packages do, 3 use `Enhances`, none `Provides`.
  Packages that provide `firmware(…)` count too, some of them have no `modalias(…)`
  (`wireless-regdb`).
- A click on a pattern label (`In pattern: kde`, `Pattern: kde`), in the table or in the details,
  sets the Pattern filter to that pattern and clears the search and the other filters, so that the
  whole pattern is shown. The sort order and the details do not change.
- For a package that is installed only as a dependency the details panel says "Will be installed as
  a dependency; it cannot be deselected here." (or "Estimated to be installed as a dependency; …").
- **Installation set in the summary bar** (M4):
  - Exact mode: "873 packages selected in total / 2.65 GiB". Estimate mode: "836 packages
    selected in total (estimate) / 2.65 GiB", plus a help button whose popover explains what the estimate includes (the
    hardware and file system packages) and what it misses (storage and boot loader packages,
    §6.4.1 item 6), and says "For the exact list, install the package selector with the
    inst.dud= boot option, or boot with inst.solver_testcase=1."
  - The text is a link that sets the Status filter to "Manually selected" and
    "Automatically selected": together they are the installation set.
  - **No size of its own:** the only total size on the page is Agama's `usedSpace`, with two
    decimals as on Agama's pages. Without a set (disabled, not computed yet, failed) it is shown
    alone: "Agama used space 2.65 GiB". A sum of the packages' installed sizes differs from it
    even for the same set, because libzypp uses the `diskusage` data of `susedata.xml` and adds
    2 KiB per file for partly used blocks. On the VM, 1,009 packages with 72,050 files sum up to
    6.06 GiB; `usedSpace` is 6.24 GiB, which this formula reproduces exactly.
  - A spinner while the daemon computes a new set (the previous one stays visible), an orange
    "Dependency conflicts" label with the problems in a popover (the set leaves out the
    conflicting requests), "No installation set" with zypper's message when it failed, and
    "without x, y" for names zypper did not find.
- Patterns in the installation set count as selected for the `In pattern: …` labels, even when the
  proposal does not list them (patterns pulled in by other patterns). The Pattern filter
  describes such patterns as "… · will be installed".
- **Theme follows Agama's own setting:** at startup (an inline script in `index.html`, before
  first paint) the page applies the same logic as Agama's `index.html`. It reads `localStorage`
  `agm-color-scheme` and `agm-contrast` (JSON strings: `"light"`/`"dark"`/`"system"`,
  `"high"`/`"system"`) and toggles `pf-v6-theme-dark` and `pf-v6-theme-high-contrast`, with
  `prefers-color-scheme` / `prefers-contrast` used for `"system"`. A `storage` event listener
  follows changes made in an open Agama tab.
- **Agama's styles:** the page links Agama's own stylesheet (`../index.css`: its fonts, design
  tokens and PatternFly overrides), then `brand.css` and the product stylesheet
  (`../assets/appearance/…`), so it looks like the installer. The build puts the page's own
  stylesheet before them, because both contain PatternFly and Agama's must win; rules in
  `app.css` that compete with Agama's need a higher specificity. The page keeps its own PatternFly,
  so it still works when a stylesheet is missing or Agama uses another PatternFly version.
- The texts follow Agama's UI language, like the UI extension (§8.9). They come from gettext
  catalogs, with English as the fallback (§12a).

### 8.6 Selection model and applying changes

- **Draft:** `{add: Set<string>, remove: Set<string>}` relative to the current
  `config.software.packages`. It is stored in `sessionStorage`, so a reload keeps it.
- **Apply:**
  1. Stage is `configuring` (otherwise the page shows the installation notice instead, §8.8).
  2. `GET /api/config` (fresh) → `base`.
  3. `next = base.software.packages` minus `remove`, plus the `add` entries that are missing
     (appended in sorted order; existing entries keep their order). Entries not managed by the
     draft are never touched, including unknown names or capabilities set by profiles.
  4. `PATCH /api/config {"update": {"software": {"packages": next}}}`.
  5. Show a progress indicator from `ProgressChanged{software}` until `ProposalChanged{software}`
     or `TaskFinished{software_config}` arrives (timeout 60 s), then refetch issues, proposal and
     config, and clear the draft. The wait is armed before the PATCH is sent, so a fast proposal
     is not missed. When `next` equals `base` nothing is sent.
- **Apply failures:**
  - 400 (schema), 422/409 or 500 (for example the stage changed in the meantime): show an error
    alert with the server's `problem+json` `title`/`detail`, and keep the draft.
  - Network error or timeout: keep the draft and offer "Retry".
  - 401: back to the login page; the draft stays in `sessionStorage`.
  - The apply button is disabled while an apply is in progress, so there are no concurrent
    PATCHes from one tab. Selection changes are disabled during the apply as well.
- **Rebase:** when `ConfigChanged{software}` arrives from someone else (or a profile load), refetch
  the config. Draft entries that are already satisfied are dropped silently.
- There is no auto-apply in v1, because each apply re-runs the whole Agama pipeline (§2.3).
- Issues of class `selectResolvable` are matched to rows by checking which configured names are
  missing from the index. The issue text itself is not parsed.

### 8.7 Data refresh

- On the WebSocket events `SystemChanged{software}`, `ProposalChanged{software}` and
  `ProgressFinished{software}`, fetch `status.json`. While `state` is not `ready`, poll it every
  1 s, for at most 120 s. There is also a safety poll every 30 s.
  - After each of these events the page also polls at 1 s for 30 s while the state is still
    `ready`: the daemon notices a repository change only after Agama's quiet period, when Agama
    sends no further event, so without this the page found a new generation only with the
    safety poll, up to 30 s late (§2.11).
- When the generation changes, load the new manifest and index in the background, swap the model
  atomically, and keep the search query, filters and scroll anchor (by package name). Show a
  toast: "Package list updated".
  - The model, its rows and its row state on screen form one snapshot. The snapshot changes only
    when the worker has answered for the new generation, so the table never shows an empty list
    or labels of another generation in between. The details panel only uses the detail shards
    of the shown generation (variant indexes differ between generations).
- When `estimateId` changes, fetch the estimate file and update the labels and the summary bar.
  The previous set stays on screen until the new file is loaded.
- For the first **5 s** after a software event, `status.json` is polled every **250 ms** (then
  every 1 s up to 30 s, above): exact mode publishes the set a few milliseconds after
  `TaskFinished`, and the 1 s budget of M4 leaves no room for a 1 s poll (§2.13).
- **`StageChanged` away from `configuring`:** stop all polling, terminate the search worker, drop
  the row model and the loaded details (so the browser frees them as well), and show the
  "Not available during installation" notice. The daemon deletes the data at the same moment
  (§6.8), so any data request still in flight may get a 404; it is ignored once the stage has
  changed. Unapplied draft changes are discarded with the rest; the notice says so if the draft
  was not empty.
- **Optional (M6):** cache the index in IndexedDB keyed by generation, if measurements show that
  the index load takes more than 1.5 s. It is not needed on a LAN: about 1.5 MB to download plus
  roughly 150 ms to parse is expected.

### 8.8 Error and edge states

| Situation                                          | Behaviour                                                                                                                                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 401 at any time                                    | Go to the login page, then return with the draft intact.                                                                                                                              |
| WebSocket closed                                   | Reconnect with backoff, show a "Connection lost" banner, and refetch everything on reconnect.                                                                                         |
| `stage` ≠ `configuring` (at startup or later)      | Empty state "Package selection is not available during installation" with a "Back to installer" link. The package list is not shown, because the daemon has released its data (§6.8). |
| Data file 404 or 503 while `stage` = `configuring` | Treated like a missing `status.json`: refetch `status.json` and show its state (the daemon may be restarting).                                                                        |
| No product selected / no repos                     | Empty state: "Select a product in the installer first" + link to `/`.                                                                                                                 |
| `status.json` 404 or 503                           | Empty state explaining how to deploy or start the daemon (§7).                                                                                                                        |
| `status.state = error`                             | Warning banner with the daemon message; the last good data stays visible.                                                                                                             |
| Estimate `conflict`                                | The summary bar shows "Dependency conflicts (estimate)" with the problem list in a popover.                                                                                           |

### 8.9 Agama UI integration: packages in the overview's Software card

A small extension script (`packages/ui-extension`, built to `ui-extension.js`) adds the package
selection to the **Software** card of Agama's summary (overview) page: a few plain-text lines
with the number of selected packages, unknown names and the installation set. It also adds an
**Additional packages** section to Agama's Software page (item 10), which lists the selection
and links to the package selector.
The script is loaded through a tag in Agama's `index.html`, added by the gateway (§6.6, §6a.3). A separate "Packages" card after the
Software card was implemented in M5a (measurements in §2.15) and replaced in M6 (D10); the
section and the translations were added in M6 (§2.16).

**Feasibility was checked with a prototype on the VM** (agama-web-ui 25+1637, headless Firefox
161). A card was inserted after the Software card with the same look. It disappeared on
`#/software`, was re-inserted when returning to the overview, and updated to
"3 packages selected – htop, vim, mc" after a `PATCH /api/config`. React reported no errors.
The files were reverted afterwards.

#### Technology

- TypeScript compiled into **one self-contained classic script**, ≤ 80 KB gzipped (the build
  fails above that). It is 65 KB, most of it React and the PatternFly React components. React
  is the extension's own copy, because Agama's is internal to its bundle; it renders the
  overview summary and the Software page section into nodes of their own (`render.ts`).
  PatternFly's CSS is not bundled: the styling comes from the PatternFly CSS Agama already
  loads. The script is wrapped in an IIFE and defines no globals. Its translations are separate
  small modules (§12a). Until M6 the limit was 10 KB (4.2–5.9 KB, without React); it was raised
  to build the section from PatternFly components instead of hand-written markup (D9).
- Every entry point (the observer, timers, WebSocket handlers, promise chains) goes through one
  guard. On an unexpected error it logs one `console.warn`, disconnects the observer and the
  WebSocket and stays inactive. **It must never break the Agama UI.** Failed requests are not
  errors: the summary keeps what it showed (Agama may be restarting).

#### Anchors in Agama's DOM

These are internal Agama class names, not an API. They are checked against the Agama source of
`web/src/components/overview/InstallationSettings.tsx`, `SoftwareSummary.tsx` and
`components/core/Summary.tsx`:

| Anchor                                                                          | Use                                                                                                                          |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `div.installation-settings-summary`                                             | The grid of summary cards.                                                                                                   |
| `.agm-summary` containing `h3 a[href="#/software"]`, a direct child of the grid | The Software card.                                                                                                           |
| `.agm-summary__body`, a direct child of the Software card                       | The card body. Its only React child is the flex column with Agama's value and description; the summary is appended after it. |

If any anchor is missing, the extension does nothing. The installer then simply looks as it does
without the extension. `scripts/check-agama-anchors.mjs` checks the matching Agama sources in CI
(§14).

#### Behaviour

1. **Insertion:** a `MutationObserver` on `document.documentElement` (`childList`, `subtree`)
   calls `ensure()`, which is cheap. It returns at once when the summary
   (`id="aps-packages-summary"`) is the last child of the Software card's body, and does nothing
   without the anchors. Otherwise it appends an empty block to the body: a flex column with
   Agama's gap (`pf-v6-l-flex pf-m-column pf-m-gap-sm`) and one gap above it
   (`pf-v6-u-mt-sm`). The block is added while the Software card is still loading too; Agama's
   skeletons are inside its own column. If something is ever appended after the block, it is
   moved to the end again.
2. **React coexistence:** the block is a foreign node inside a React-managed card. React only
   inserts and removes its own nodes, and in the body it only manages the column before the
   block, so it never inserts nodes around it. When React re-creates the card (navigation), the
   block disappears with it and the observer adds it again. The extension never modifies nodes
   owned by React.
3. **Content:** the extension's React renders the block (`summary.tsx`). Every line is a
   `<small>` with the classes of Agama's description (`pf-v6-u-text-color-subtle text-balance`).
   The block has no link and lists no names: the overview only summarizes, and the package
   selector is reached from the Software page section (item 10), like Agama's own patterns.

   | State                                                                            | Lines, in this order                                                                                                                                                                                                                                                           |
   | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
   | Loading                                                                          | – (the block is empty)                                                                                                                                                                                                                                                         |
   | n selected, installation set available (stage `configuring`)                     | "Additional 3 packages selected, in total about 873 packages will be installed." The set comes from `status.json` + the installation-set file (§5.7); "about" only for the zypper estimate, not for Agama's exact result. While a new set is computed, the previous one stays. |
   | Empty selection, installation set available                                      | "In total about 873 packages will be installed."                                                                                                                                                                                                                               |
   | n selected, no installation set (loading, daemon missing, outside `configuring`) | "Additional 3 packages selected"; nothing for an empty selection                                                                                                                                                                                                               |
   | Names Agama cannot find (`selectResolvable` issues of the software scope, §2.10) | + "n packages not found" (bold). Agama shows the warning icon and "Invalid software selection" in the same card itself.                                                                                                                                                        |
   | Daemon not running (`status.json` 404 or 503), stage `configuring`               | + "Package data service is not running" (instead of the installation set)                                                                                                                                                                                                      |

   The sentence is built from two plural messages ("Additional %s package selected",
   "in total %s package will be installed.") joined by a translatable "%s, %s", because one
   message cannot have two plural numbers. Translator comments explain the parts.

   React only changes the nodes that differ, so a render with an unchanged view does not wake
   the `MutationObserver`.

4. **Data:** `GET /api/status` (stage), `GET /api/config` (`software.packages`),
   `GET /api/issues` (unknown names), `GET /api/system` (the UI language, item 7), and `status.json` + the installation-set
   file (§4.2). All are same-origin, with Agama's login cookie, and fetched with `cache: "no-store"`. An
   installation-set file is only fetched when `status.json` names a new id (the files never
   change).
5. **Start:** nothing happens until the summary or the section is first inserted (the overview
   is only shown after the login). Then `GET /api/auth` must return 200 (an empty body, §2.15);
   on a 401 the extension waits for the next insertion, and while Agama cannot be reached it retries every 5 s.
6. **Updates:** the extension opens its own `/api/ws` connection **only after `GET /api/auth`
   returns 200**; the prototype connected before login and logged a console error. On
   `ConfigChanged`, `ProposalChanged` or `IssuesChanged` of the software scope it refreshes,
   debounced by 300 ms; on `StageChanged` at once. On a close it backs off (5 s doubling to
   60 s) and checks `GET /api/auth` before reconnecting; a 401 stops it until the summary is
   inserted again. A reconnect refreshes, because events may have been missed. It disconnects
   when the page is hidden (`visibilitychange`) and reconnects (and refreshes) when it is visible
   again. Every new insertion of the summary (navigation back to the overview) refreshes too.
   The daemon publishes the installation set without an Agama event, so `status.json` is polled
   while the summary is shown and the page is visible: every 1 s for 15 s after a software event,
   every 2 s while the daemon is busy (`starting`, `indexing`, `estimating`,
   `waiting-for-repos`, or an estimate `pending`), otherwise every 30 s.
7. **Language:** Agama's UI language (§12a), read from `GET /api/system` (`l10n.locale`) when
   the extension starts, after `SystemChanged{scope: "l10n"}`, after a reconnect, and when the
   page becomes visible again. Other events do not read it, because the response is about 82 KB.
   The catalog for the language is imported on demand from
   `/packages/ui-extension/<name>-<hash>.js`; English needs no request. If the import fails, the
   current language stays. Numbers are formatted for the language (`1.234 Pakete`).
8. **Stage:** outside `configuring` the extension does not fetch any data files (they have been
   deleted, §6.8). If the summary is visible at all, it shows the selection from `/api/config`
   only, without the installation-set line and without the "not running" message. Agama itself
   leaves the overview during installation, so in practice the summary is not visible then. The extension
   closes its WebSocket, stops polling and stays inert.
9. **Link target:** a plain navigation to `/packages/` (the section's buttons; the overview
   summary has no link). The breadcrumbs of the package
   selector page link back to `/#/` and `/#/software` (§8.5).
10. **Software page section** (M6): an "Additional packages" section on Agama's Software page,
    after "Additional patterns". It is described below.

#### The Software page section

The same observer and controller handle it: one state, one refresh, and one render for both the
summary and the section. The section (`software.tsx`) uses the same PatternFly React components as
Agama's sections: `Page.Section` (a compact `Card` with `CardHeader`, `Flex`, `Title`,
`CardBody`, and a `CardFooter` with a `Split`), the `NothingSelected` empty state
(`EmptyState` with `EmptyStateBody`, `EmptyStateFooter` and `EmptyStateActions`), and a plain
`List`. Agama's `Link` is a `Button` rendered as an `a`. The PatternFly version is the one Agama
uses (6.7.0), so the markup matches Agama's. Only the grid item's layout classes (`pf-*` of the
patterns item, `pf-m-6-col-on-lg`) are copied from Agama's section.

The extension's own React renders the section into its grid item (`createRoot`, then
`flushSync` so that the DOM is current when the render call returns). React only changes the
nodes that differ, so a render with an unchanged view does not wake the `MutationObserver`. When
Agama re-creates the grid, the old root is unmounted and a new one is created in the new item.
Every component with an OUIA id gets a fixed one (`aps-software-packages…`). Generated ones would
come from this React's own `useId` counter and could repeat Agama's
(`OUIA-Generated-Title-:r2:`).

| Anchor                                                                | Use                                                                                                                 |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `location.hash` is exactly `#/software` (query ignored)               | Only the Software page itself; its sub pages (`#/software/patterns/select`, …) get nothing.                         |
| `main a[href="#/software/patterns/select"]`                           | The "Additional patterns" link, in its footer ("Change patterns") or in its empty state.                            |
| its `.pf-v6-l-grid__item` ancestor, whose parent is a `.pf-v6-l-grid` | The grid item the section is inserted after (`id="aps-software-packages"`). If React moves it, the section follows. |

| State            | Header                                                                                                   | Body                                                                                                                                         | Footer                             |
| ---------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Nothing selected | "Additional packages" and the description "Individually selected packages, in addition to the patterns." | Agama's empty state: "None selected", a line of text and a primary "Select packages" button                                                  | none                               |
| n selected       | + "n selected" (like the patterns' "3 of 16 selected")                                                   | The first 10 names next to each other, wrapping (PatternFly's inline list), "…and n more", and "n packages not found" (bold, warning colour) | secondary "Change packages" button |

All links go to `/packages/`. Like the summary,
the section is a foreign node in a React-managed container: it disappears when React replaces
the grid, for example for the progress screen of a new proposal, and the observer inserts it
again.

#### Implementation

`packages/ui-extension/src/`: `main.ts` (the guard and the `MutationObserver`), `controller.ts`
(start, refresh, polling, stage, visibility, language), `summary.tsx` (the overview summary:
`ANCHORS`, `ensureSummary`, `renderSummary`), `render.ts` (the React roots), `software.tsx` (the Software page section: `SOFTWARE_ANCHORS`,
`ensureSoftwareSection`, `renderSoftwareSection`, and its PatternFly React components), `view.ts` (the texts as a pure function of
the state), `api.ts` (requests), `ws.ts` (events and backoff), `i18n.ts` (the catalogs on demand),
`catalogs.ts` (the name → file map, replaced by the build). The prototype of the first, separate
card (about 70 lines) is reproduced in **Appendix A**.

---

## 9. Performance requirements

| Metric                                                                                         | Target                                                                    | Notes                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Daemon reindex, Tumbleweed (OSS + non-oss + update, about 53k variants)                        | ≤ 5 s, ≤ 300 MB peak RSS of the reindex child                             | Measured on the VM (M1): 2.0–2.3 s, 205–209 MB (§2.9). Leap 16.1 OSS (40k variants after the arch filter): 168 MB locally                                                                                                                                                                                                                                                            |
| Daemon unit in total during a reindex (cgroup `memory.peak`: daemon, child and the tmpfs data) | ≤ 300 MB                                                                  | Measured on the VM (M1): 219 MB over 6 reindexes                                                                                                                                                                                                                                                                                                                                     |
| Daemon reindex, synthetic 150k+ variants (headroom)                                            | ≤ 10 s, ≤ 512 MB peak RSS of the reindex child; never near `MemoryMax=1G` | Measured locally (M1): 158,166 variants (the fixture in 3 repos), 3.8 s, 390 MB; the VM is about 2 × slower. Memory grows with the variant count, about 1.8 MB per 1,000 variants                                                                                                                                                                                                    |
| Installation set shown on the page after `TaskFinished{software_config}`                       | ≤ 1 s exact, ≤ 3 s estimate                                               | Measured (M4): 306–372 ms exact (the daemon publishes in 2 ms), 608–1371 ms with zypper (§2.13)                                                                                                                                                                                                                                                                                      |
| Daemon estimate (zypper)                                                                       | ≤ 2 s                                                                     | Measured: 0.55–1.0 s for the default Tumbleweed set (836 packages), 0.62 s for a 2,714-package desktop selection (§2.8.3). The first estimate of a generation also runs `zypper inr` (0.6–1.4 s, §6.4.1)                                                                                                                                                                             |
| Index transfer size                                                                            | ≤ 2 MB gz                                                                 |                                                                                                                                                                                                                                                                                                                                                                                      |
| Page: first paint                                                                              | ≤ 1 s                                                                     | App bundle ≤ 600 KB gz. Measured (M2): 87–191 ms; bundle 163 KB JS + 90 KB CSS gz (§2.10)                                                                                                                                                                                                                                                                                            |
| Page: index loaded and table interactive                                                       | ≤ 2 s on LAN                                                              | Measured (M2, from localhost on the VM): 319–575 ms                                                                                                                                                                                                                                                                                                                                  |
| Search/filter latency                                                                          | ≤ 50 ms p95                                                               | 60k rows, worker. Measured (M2) in the VM's Firefox: p95 6–8 ms over 53k rows                                                                                                                                                                                                                                                                                                        |
| Scrolling                                                                                      | 60 fps                                                                    | Virtualization, at most about 60 DOM rows. Measured (M2): about 30 DOM rows                                                                                                                                                                                                                                                                                                          |
| Page heap                                                                                      | ≤ 150 MB                                                                  |                                                                                                                                                                                                                                                                                                                                                                                      |
| `data/` on tmpfs (`/run`)                                                                      | ≤ 60 MB (2 generations)                                                   | §5; checked by the daemon                                                                                                                                                                                                                                                                                                                                                            |
| Root (copy-on-write) growth caused by the daemon                                               | 0 bytes after deployment                                                  | §2.1, §5                                                                                                                                                                                                                                                                                                                                                                             |
| RAM released after the stage leaves `configuring`                                              | data deleted and daemon exited within 5 s                                 | §6.8                                                                                                                                                                                                                                                                                                                                                                                 |
| Daemon memory when idle                                                                        | ≤ 40 MB anonymous (`RssAnon`), no growth across reindexes                 | Measured (M4, with estimates): 38–42 MB over 30 zypper rounds, 39 MB when idle (§2.13). Measured (M1): 28 MB anonymous, unchanged after 6 reindexes; VmRSS 92 MB, of which 64 MB are file-backed pages of the Node binary and its libraries, which are shared and already in RAM on the live image (a bare `node` shows 54 MB RSS there). The reindex runs in a child process (§6.1) |
| Peak of repeated reindexes                                                                     | each reindex within 5 % of the first one                                  | Measured (M1): 205–209 MB over 6 reindexes; this is why reindexes run in a child process (§2.9)                                                                                                                                                                                                                                                                                      |
| Gateway: added time per request                                                                | ≤ 2 ms p95                                                                | Measured: 0.5 ms (§2.18)                                                                                                                                                                                                                                                                                                                                                             |
| Gateway: memory                                                                                | ≤ 40 MB anonymous, no growth                                              | Measured: 24 MB, 39 MB after 20,000 requests, then stable (§2.18). It stays during the installation                                                                                                                                                                                                                                                                                  |
| Gateway: delay of local requests by a crash                                                    | ≤ 1 s, no failed new connection                                           | Measured: 0.55 s, no failed connection in 5 crashes (§2.18)                                                                                                                                                                                                                                                                                                                          |

Performance tests also run against a synthetic 150k-package index, generated by duplicating the
fixture, to keep headroom. For the daemon, the synthetic root is the fixture linked as three
repositories (158,166 variants, 52,722 names).

**How memory is measured:** peak RSS is `VmHWM` from `/proc/<pid>/status` (of the reindex child
for the reindex rows; `bench/reindex.mjs` reports it for `--once`). Idle memory is `RssAnon` of
the daemon process. The unit total is `memory.peak` of
`/sys/fs/cgroup/system.slice/agama-package-selector.service`. VM measurements are taken after a
reboot (§7.3).

---

## 10. Security

- **Remote access is Agama's decision (D15):** no deployment changes it. By default the installer can
  be reached from the network, as without the extension; `inst.remote=0` limits it to the live system.
  - Agama itself always listens on `127.0.0.1` only. The gateway listens on the network addresses,
    unless `agama.conf` contains `inst.remote=0` anywhere, the same check as in Agama's own unit and in
    `agama-issue-generator`.
  - Everybody in the network can then open the page and the login form, but not the package data. As
    without the extension, they can try passwords, and the certificate is self-signed. `README.md`
    ("Remote access") says how to turn the access off.
  - SSH is not affected by the option, so an SSH tunnel always works.
- **The gateway** sees all traffic of the installer, the passwords and tokens included, and it
  handles requests from the network, unless `inst.remote=0` is given.
  - Package data is only returned after Agama has accepted the login (§6a.3). The page, its scripts and
    the translation catalogs stay public; they contain no data of the installation.
  - It logs no headers, bodies or query strings, and stores nothing.
  - It uses no HTTP library, only Node's own modules, and can neither read the API token nor the zypp
    root (§6a.1).
  - Agama sees every client as local. This only affects its redirect of plain HTTP, the one place in
    the Agama sources that checks the client's address; the gateway does it instead. This must be
    checked again for new Agama versions (§14).
  - The API is read-only and the cookie is `SameSite=Strict`, so other web sites cannot use it.
- **Rules for the data:**
  - Repository URLs are **sanitised**: userinfo, query string and fragment are removed. SCC or
    RMT repository URLs contain access tokens in the query string, and those must never be
    published.
  - Never symlink anything from `/run/agama/zypp` into `web_ui`, especially not
    `etc/zypp/credentials.d` or `root/.zypp`: every file in `web_ui` can be read without a login. We need no symlink there.
- **The API token** (`/run/agama/token`) is only read by the daemon, never logged and never
  written to `data/`.
- **The daemon runs as root** (it needs the token and the zypp root). It is hardened with
  systemd properties (§6.1). It listens on no TCP port, only on a unix socket
  for root (§6.9), and never writes under
  `/run/agama/zypp` itself (for the zypper child, see §6.5).
- **The page** never stores tokens (the cookie is HttpOnly). All metadata is rendered as text
  (React escaping); links are shown only for `http(s)` URLs, with
  `rel="noopener noreferrer"`.
- **The UI extension runs inside the Agama UI origin** and has the same rights as the Agama UI.
  It therefore follows the same rules: it renders text only (React escaping, never `innerHTML` with data), and it only reads: `/api/auth`, `/api/status`, `/api/config`, `/api/issues`, `/api/system`,
  `/api/ws`, our own data (§4.2) and its translation catalogs.
- **Translation catalogs** are compiled at build time. A catalog's `Plural-Forms` expression is
  turned into code only if it consists of `n`, numbers and C operators (§12a); anything else fails
  the build. Translations are rendered as text, like all other strings.
- **Bootstrap supply chain:** `bootstrap.sh` checks the tarball's SHA-256 before extracting it.
  The script itself should come from HTTPS.

---

## 11. Known limitations

1. **Additions only.** `software.packages` can only add packages. Packages pulled in by patterns,
   by the product, or as dependencies cannot be deselected; the API has no taboo or remove
   setting for packages. The UI explains this in the details of such packages ("Installed because
   of pattern X / estimated dependency; cannot be deselected here").
   - Checked on the VM: `{"packages":{"add":[…],"remove":[…]}}` is rejected with
     `400 … is not of type "array". /software/packages`. The `{add, remove}` form exists only for
     `software.patterns` (`PatternsConfig::PatternsMap`).
   - The only indirect ways to drop auto-selected packages are `patterns.remove` and
     `onlyRequired: true` (no recommended packages).
2. **Selection by name only.** Agama picks the version, arch and repository. The variants table is
   informative only.
3. **The installation set is exact only with `inst.solver_testcase=1`** (§6.4.0), which adds
   about 2 s to every software proposal. The DUD RPM turns it on (D11), and the
   other deployments too, unless it was turned off at boot. Without it, the zypper estimate (§6.4.1, item 6) is
   approximate and always labelled as such.
4. **Pre-script side effects:** the bootstrap entry is visible in the Agama config for a few
   seconds, until the daemon removes it (§6.7). Removing it costs one extra config apply
   (about 1.3 s). If the GET/PUT race of §6.7 is lost three times in a row, the entry stays and a
   warning is logged.
5. **Node dependency:** Node is in the image only for openQA. If it is dropped, use Option D or a
   single static binary (for example `bun build --compile` / `deno compile`; to be evaluated).
6. **Package data appears only after Agama has loaded the repositories**, that is, after a product
   is selected and, for SLE, after registration.
7. **Read-only zypper next to Agama:** zypper reads the solv files Agama owns. Jobs run only while
   Agama is idle (§6.2), and failures are retried. If problems ever show up, the fallback is to
   copy `etc/zypp` and `var/cache/zypp/solv` to a private root (about 30 MB, tmpfs) before each
   estimate.
8. **Package summaries and descriptions are English** in every UI language:
   `susedata.<lang>.xml` covers too few packages (§2.16). Strings without a translation are
   English too (§12a).
9. **No package list after the installation has started.** The daemon deletes its data when the
   stage leaves `configuring` (§6.8), so the page cannot be used to look at the package list
   during or after the installation. The selection itself stays visible in Agama's config.
10. **The UI extension depends on internal Agama markup** (§8.9). An Agama UI change can make
    the packages summary or the Software page section disappear silently, but it cannot break the installer. The CI job checks the anchors
    against the latest Agama sources (§14).
11. **The pre-script restarts Agama's web server:** the configuration and the logins are lost, and
    without `inst.auto` the profile has to be loaded twice (§7.1).
12. **All clients depend on the gateway**, unattended installations included. systemd restarts it, but
    there is no way around a gateway that cannot run at all (§6a.6).
13. **A port other than 80 and 443 leads directly to Agama:** `127.0.0.1:9180` on the live system, without
    the extension. It is not reachable from the network.

---

## 12. Possible later extensions

- **More end-points of the REST API** (§6.9). The gateway needs no change for them:
  - "what-if" questions ("selecting X adds N packages", using a zypper dry-run of the current
    selection plus X, about 0.5 s) and file search (`filelists-ext`). They start work on the
    system, so they need a limit of one at a time.
  - **events** (Server-Sent Events) for status changes, instead of polling `status.json` (§8.7).
- **Extension API in Agama:** if Agama forwards `/api/extensions/<id>/api/` itself (a proposal in
  `extending.md`), the gateway is not needed anymore.
- **Storage and boot loader packages in the estimate:** derive them from the storage proposal
  (Btrfs → `btrfsprogs`, `snapper`; the boot loader → `systemd-boot`/`grub2`, `sdbootutil`, …)
  to close the remaining gap of §6.4.1 item 6. This copies Agama internals and would need
  updates when Agama changes, so it is left out for now.
- **What-if with the exact testcase:** load `/run/agama/testcase/testcase.t` into a solver with
  one more `job install name X` and re-solve. This needs a libsolv `testsolv` binary, which is not
  in the image, so zypper dry-run is the practical path.
- **Translated package summaries** from `susedata.<lang>.xml`, if the repositories ever cover
  enough packages (§2.16). The daemon would have to download them itself, because libzypp only
  fetches the ones for Agama's locale.
- **IndexedDB cache of the index** (M6 option, not needed): the page loads the index in
  319–575 ms, well under the 1.5 s that would justify it.
- Support for non-rpm-md repositories through `zypper search` (§6.3).
- **Upstream UI extension hook:** a small Agama change, for example `index.html` loading an
  optional `assets/extensions/*.js` the same way it loads `brand.css`, or a documented slot in the
  overview grid. That would remove the added script tag (§6.6, §6a.3) and the dependency on internal
  markup (§8.9).
- **Upstream: package removal.** This is a small change, because the software backend already
  supports it generically:
  - `ResolvableSelection::Removed` (`agama-software/src/model/state.rs`) is not tied to a
    resolvable type.
  - `ZyppServer::write()` unselects "removed" resolvables of any type after the first solver run,
    then solves again (`unselect_resolvable(name, type)`).
  - Only the config format is missing. A `PackagesConfig` enum mirroring `PatternsConfig` (list,
    or `{add, remove}`), with `remove` mapped to `ResolvableSelection::Removed` in
    `SoftwareState` (the same code path as `PatternsMap.remove`), plus the generated JSON schema.
    Once that exists, the page gets a "Do not install" toggle for auto-selected packages, and the
    draft (§8.6) gains a `taboo` set.
- **Upstream proposal** (long-term, to retire the daemon): `GET /api/software/packages?search=…`
  with pagination, `GET /api/software/packages/{name}`, and per-package selection state in the
  proposal.

---

## 12a. Translations

Added in M6 (2026-12-21); findings in §2.16. The package selector page, the overview's packages summary and the
Software page section follow **Agama's UI language**. They use gettext catalogs, with English as
the source language and the fallback.

- **Catalogs:** `po/agama-package-selector.pot` is the template and `po/<name>.po` are the
  translations. A catalog is named like a locale without the encoding: `de`, `pt_BR`, `zh_CN`.
  For the locale `de_AT.UTF-8`, `de_AT` is tried first, then `de`. Fuzzy, obsolete and
  untranslated messages are left out, so they are shown in English. The
  15 languages of Agama's menu are translated (ca, de, es, fi, fr, id, it, ja, ka, pt_BR, ru, sv,
  uk, zh_CN, zh_TW). They were machine-translated on 2026-12-24, with Agama's own terms for
  "pattern", "repository" and so on, and need a review by native speakers (README). A unit test
  checks the plural forms and the placeholders.
- **Marking strings:** `_("text")`, `n_("singular", "plural", n)` and `N_("text")` (marks a
  string for extraction that is translated later, for example a constant). Placeholders are
  printf-style, `%s`, `%d`, or positional `%1$s`, which let a translation reorder them. `format()`
  fills them in as they are: numbers are formatted by the caller with `number()`, which uses the
  UI language (`Intl.NumberFormat`). A comment starting with `TRANSLATORS:` right before the call
  goes into the template.
- **Template:** `npm run i18n` (`scripts/i18n.mjs`) finds the calls with the TypeScript compiler
  in `packages/web/src/**/*.{ts,tsx}` and `packages/ui-extension/src/**/*.ts`, writes the template,
  and merges it into the `.po` files with `msgmerge` when it is installed. The references list
  only the file, without the line number, so the template only changes when the strings do. The
  extractor rejects a wrong argument count, non-literal arguments of `n_` and `N_` (`_` also takes
  a variable holding an `N_` string), the same text with and without a plural form, and calls at
  module level, which would run before a catalog is loaded. A unit test fails while the template
  is out of date.
- **Shared runtime** (`packages/shared/src/i18n.ts`): `Translator` (`_`, `n_`, `format`, `number`),
  `pickCatalog` and `languageTag` (`zh_TW.UTF-8` → `zh-TW`). A catalog is
  `{ language, plural: (n) => index, messages: { msgid: [msgstr, …] } }`. The build compiles each
  `Plural-Forms` expression into the `plural` function. It accepts only `n`, numbers, parentheses
  and C operators, and checks that the expression gives a valid index for 0–999; anything else
  fails the build.
- **The page:** a Vite plugin (`poCatalogPlugin`, `scripts/lib/i18n.mjs`) compiles each `.po` file
  into its own chunk (`import.meta.glob`, 0.7 KB gzipped for 31 messages), so only the catalog
  in use is downloaded. The language is `l10n.locale` of `GET /api/system`. That call needs a
  login, so the login form is English, as in Agama. `SystemChanged{scope: "l10n"}` invalidates the
  query. A new language re-mounts the page (`key`); the draft survives in `sessionStorage` and the
  view state in the location hash. `<html lang>` is set to the language with its region (`zh-TW`).
- **The UI extension:** the build (`catalogs-plugin.mjs`) writes each catalog, limited to
  the extension's own strings (16), to `dist/ui-extension/<name>-<hash>.js`, an ES module. The content
  hash keeps browsers from using an old catalog after an update. The deployments copy the
  directory to `web_ui/packages/ui-extension/`. The script itself only carries the
  name → file map and imports the catalog it needs (§8.9 item 7). Bundling all catalogs into the
  script would make every Agama page load download all of Agama's 14 languages (§2.16).
- **Not translated:** package summaries and descriptions (§11 item 8), the names of
  repositories, patterns and products, and the messages from Agama and the daemon that the page
  shows as they are.

---

## 13. Repository layout and build

```
/SPECIFICATION.md, /README.md
/package.json                 npm workspaces, the release version; scripts: build, dev, test,
                              lint (tsc, ESLint, Prettier check), format, bench, deploy, e2e,
                              release, new-release
/eslint.config.mjs, /.prettierrc.json
/scripts/deploy-dev.mjs       development deployment (§7.3)
/scripts/check-agama-anchors.mjs  the Agama markup the UI extension relies on (§8.9, §14)
/scripts/i18n.mjs             `npm run i18n`: the translation template and msgmerge (§12a);
                              lib/i18n.mjs: extraction, PO parsing, catalog compilation, the
                              Vite plugin
/po/                          agama-package-selector.pot and the <name>.po translations (§12a)
/scripts/new-release.mjs      version, commit, tag and push of a new release (§7.4)
/scripts/release.mjs          release build (§7.4); lib/{unit,assets,notices}.mjs: the
                              systemd-run command from the unit file, the tarball and the
                              templates, THIRD-PARTY-NOTICES.txt; test/ (Vitest)
/packages/shared/             data-format types (§5), rpmvercmp, fnv1a, URL sanitiser, the
                              translation runtime (i18n.ts, §12a)
/packages/indexer/            daemon: src/{main,cli,daemon,worker,indexer,watch,agama-client,
                              repos,primary-scanner,generation,arch,writer,estimate,product,
                              bootstrap-entry,http-api,log}.ts; test/; bench/ (reindex.mjs: `--once` time and peak
                              RSS; repeat.ts: memory over repeated reindexes);
                              esbuild → dist/indexer.mjs
/packages/gateway/            the gateway (§6a): src/{main,config,server,proxy,upgrade,upstream,
                              html,log}.ts;
                              test/ (Vitest); esbuild → dist/gateway.mjs
/packages/web/                Vite + React + PatternFly app: src/{api,data,model,search,hooks,
                              components}/, App.tsx, theme.ts, i18n.ts; test/ (Vitest, jsdom);
                              e2e/ (browser checks run on the VM, run-vm.mjs)
/packages/ui-extension/       Agama UI extension: the overview's packages summary and the
                              Software page section (§8.9): src/{main,controller,view,api,ws,
                              i18n,catalogs,render}.ts and {summary,software}.tsx (React +
                              PatternFly); esbuild →
                              dist/ui-extension.js (IIFE, ≤ 80 KB gzipped) and
                              dist/ui-extension/<name>-<hash>.js (the catalogs,
                              catalogs-plugin.mjs); test/ (Vitest + jsdom,
                              fixtures/{overview,software}.html)
/deploy/                      agama-package-selector.service (the systemd unit),
                              agama-package-selector-boot-options.service + boot-options.sh
                              (inst.solver_testcase=1 and the gateway, for the DUD RPM),
                              agama-package-selector-gateway.service and
                              gateway-setup.sh (§6a.2),
                              bootstrap.sh.in, profile-snippet.json.in, pages-index.html.in,
                              agama-package-selector.spec (DUD RPM), build-rpm-container.sh,
                              RELEASING.md, LOCAL-HOSTING.md
/.github/workflows/           ci.yml, release.yml
/spikes/m0/                   M0 spike scripts (§2.8); not part of the build
/sources/                     not in git: reference sources agama/, libzypp/, libsolv/, zypper/
                              (not part of the build), and repodata/, the Tumbleweed OSS rpm-md
                              fixture (52,722 packages, 279 MB); the tests that need them are
                              skipped without them
```

**License:** GPL-2.0-only, the same as the repository's `LICENSE` and the RPM `License:` tag.
Bundled third-party code is listed in a generated `THIRD-PARTY-NOTICES.txt` that ships in the
tarball and the RPM (in `/usr/lib/agama-package-selector/`, next to `LICENSE`). It lists the
runtime dependency closure of the page and the daemon (26 packages: React, PatternFly, TanStack,
… under MIT, `yaml` under ISC, `tslib` under 0BSD) with their license texts, plus the Red Hat
fonts that PatternFly bundles (OFL-1.1) and the package status icons from libyui (LGPL-2.1-only OR LGPL-3.0-only). The closure covers everything the bundlers can include;
a package that is only partly bundled is still listed whole.

Release artifacts and their build are described in §7.4. Local hosting is described in §7.5.
`/deploy/` additionally holds `RELEASING.md`, `LOCAL-HOSTING.md` and
`build-rpm-container.sh`. `/.github/workflows/` holds `ci.yml` and `release.yml`.

---

## 14. Testing

- **Unit tests (Vitest):**
  - primary scanner: entity decoding, chunk boundaries, src skipping, multi-repo input, and the
    full `sources/repodata/` fixture (count = 52,722);
  - index writer and atomic publishing;
  - repo INI parsing and URL sanitising;
  - `rpmvercmp` (against the libsolv/rpm test vectors);
  - draft rebase logic; search ranking and filters.
- **Component tests (RTL, jsdom):** the whole page with a mocked API, WebSocket and data files:
  login, table virtualization (rendered row count, `aria-rowcount`), search and the hash state,
  the details panel, status labels and unknown selected names, the missing daemon, the daemon's
  progress, the installation notice (at startup and after `StageChanged`), an Agama without API
  version 2, an unknown data format, and a generation swap with the toast. Selection (M3):
  checkbox and Space toggles, apply in one PATCH followed by the mocked event sequence, the
  review modal with undo, removing an unknown name in the quick view, rebase on
  `ConfigChanged`, a rejected PATCH that keeps the draft and a retry, the draft over a reload,
  the "changes discarded" installation notice, and Agama's software issues.
- **Unit tests of the selection (M3):** draft toggle/undo/rebase/merge and its storage, the apply
  sequence (stage check, merge, wait armed before the PATCH, skipped PATCH, error kinds,
  timeout), and the proposal wait.
- **Integration tests (daemon):** a fake zypp root built from the fixture plus a mock Agama
  HTTP/WS server; checks generation changes, debounce and quiet-period behaviour.
  - Installation set (M4), with a fake `zypper` script (`APS_TEST_ZYPPER`) and a temporary
    testcase directory: the rerun without unknown names, a conflict and the reuse of a kept
    file, the wait while Agama is busy, no estimate while waiting for repositories, exact mode
    (published < 500 ms after `TaskFinished`), the fallback to zypper when no new
    `solver.result` appears, and the system supplements (only system-level `supplements` are
    passed, a conflicting one is left out, none with `onlyRequired`, `inr` once per generation).
  - Parsers (unit tests): a real `solver.result` (877 packages, 7 patterns, 1 product), its
    problem lines, zypper's XML output for success, a conflict and unknown names, the boot
    option parsing, and the zypper inputs and arguments.
  - Change detection (§6.2), on a real filesystem (tmpfs in CI):
    - a libzypp-style directory swap (`rename` of a sibling temp dir onto `raw/<alias>`) with the
      WebSocket disconnected is detected through layer 2 within about 1 s;
    - deleting and re-creating the whole root (`rm -rf` + `mkdir -p` + new files) re-arms the
      watches and is detected;
    - a burst of 100 events causes exactly one fingerprint check;
    - with watches disabled, the 60 s poll still detects changes (with fake timers).
- **Browser checks on the VM** (`npm run e2e -- --host <vm> [--port <SSH port>] [smoke] [select-apply]
[search-bench] [install-set] [ui-extension] [extra-repo] [screenshots]`; the default is the
  first five): `e2e/*.ts` are bundled with `puppeteer-core`, copied over SSH and run on the
  VM against its own Firefox and `https://localhost` (`AGAMA_PASSWORD`, default `agama`).
  - `smoke` (M2): login, data loading, virtualization, search ranking, the label filter, the
    hash state and its restore after a reload, the details panel, keyboard navigation, scrolling
    to the end, and no console errors.
  - `search-bench` (M2 gate): page load times and search latency p95 ≤ 50 ms.
  - `select-apply` (M3 gate): starting from a config with one unknown name, select htop with its
    checkbox and apply (`GET /api/config` contains it), deselect it and remove the unknown name in
    the quick view and apply (the list is empty and the warning is gone), rebase after an external
    `PATCH`, a draft that survives a reload, Discard, and no console errors. The original config
    is restored with `PUT /api/config`.
  - `install-set` (M4 gate): cycles through a few `software.packages` selections, starting with
    one that differs from the current config, with `PATCH`
    and measures the time from `TaskFinished{software_config}` (its own WebSocket) to the new
    text of the summary bar's installation-set link. The budget follows the mode the VM runs in:
    1 s exact, 3 s estimate. It also checks the filters for the set and the label of
    `glibc`, and restores the config with `PUT`. `ROUNDS` sets the number of selections.
  - `screenshots`: the main states for visual review, including the action bar and both modals
    (it selects packages temporarily and restores the original config).
  - `install-release` (destructive, never in the default run): starts a real installation and
    checks the release of §6.8 and the installation notice (see "Releasing the data" below).
    Agama must have no pending issues, so the VM needs a root password and a storage config.
  - `extra-repo`: adds the devel:tools repository through `PATCH /api/config` (with
    `gpgFingerprints`, so Agama asks no question), waits for the new generation, checks the
    "Package list updated" toast, the kept search, a name that only the new repository has, and
    the repository filter, then restores the config and waits for the generation without it.
- **Bootstrap entry removal (§6.7):**
  - Integration tests against the mock Agama server (which now accepts `PUT`/`PATCH` with
    Agama's merge rules): the entry alone (PUT without `scripts`, only once Agama is idle), the
    entry next to the user's scripts (PATCH with the remaining ones, `post` kept), an entry
    re-added by a profile (`TaskFinished{pre_scripts}`), a lost race with retries and giving up
    after three attempts, and no writes without the flag.
  - On the VM (manually, §2.14): after `agama config load …/profile-snippet.json`,
    `agama config show` contains no `scripts` key.
- **Packaging (`scripts/test/packaging.test.ts`):** the `systemd-run` command carries every
  `[Service]` setting of the unit file; `boot-options.sh` against a temporary `agama.conf`
  appends `inst.solver_testcase=1` (also after a last line without a newline), keeps an option
  given at boot (`=0`, upper case, a bare key), adds it only once, creates no missing file and
  exits with 0; its unit runs before Agama from `multi-user.target`, and the RPM spec ships the
  `.wants/` link; `bootstrap.sh` run against a temporary root
  (`APS_BOOTSTRAP_ROOT`) with stubbed `systemctl`, `curl`, `systemd-run` and `hostname`: it
  installs the verified tarball (old files removed) and starts the daemon
  with the removal flag; a wrong checksum or a failed download installs nothing and still exits
  with 0; a running daemon is left alone, and a DUD-installed unit is started; the profile
  snippets; and the third-party notices.
- **Translations (§12a):**
  - `scripts/test/i18n.test.ts`: the template is up to date; extraction (plurals, `N_`,
    `TRANSLATORS:` comments, file-only references, the argument checks, calls at module level);
    PO parsing with a German fixture (`scripts/test/fixtures/de.po`: multi-line strings,
    escapes, plurals, and skipped fuzzy, untranslated and obsolete entries); `Plural-Forms`
    (Russian's three forms; `alert(1)` and out-of-range indexes are rejected); the page's Vite
    modules; the extension's catalog modules with its own strings only, their hashed names, and the
    name → file map in the script.
  - `packages/shared/test/i18n.test.ts`: locale → catalog and BCP 47 tag, plurals, numbers,
    positional placeholders and `%%`.
  - Page (`page.test.tsx`): German from `/api/system`, and English again after
    `SystemChanged{l10n}` with the draft kept; a language without a catalog stays English; an l10n
    event with the same locale does not re-mount the page.
  - UI extension: the language at the start and after `SystemChanged{l10n}` (with `1.234` for German), no
    `/api/system` request on other events, a failed catalog import that keeps the current
    language, and the last of overlapping language changes winning.
- **UI extension:**
  - Unit tests (Vitest + jsdom) with the overview grid as Firefox rendered it on the VM
    (`test/fixtures/overview.html`, §2.15): the summary is added once, at the end of the
    Software card's body after Agama's value and description, without a card of its own;
    re-inserted after the grid is re-created; moved back to the end when a node is appended
    after it; added while the card is loading; nothing without the anchors. Its plain-text
    lines (no link, no names): the number of selected packages and the installation set in one
    sentence, only the total for an empty selection, "about" only for the estimate, nothing while
    loading, the bold not-found line, updates in place. The texts and plurals.
  - The Software page section, with the page as Firefox rendered it on the VM
    (`test/fixtures/software.html`): inserted once after "Additional patterns" with the grid
    item's layout classes, only on `#/software` itself, nothing without the anchors, moved
    after a moved patterns item, the empty state, ten names with "…and n more", unknown names,
    and names rendered as text. Controller: the section follows config changes, and comes back
    after the grid is re-created.
  - Controller tests with a mocked Agama (`fetch`, a fake `WebSocket`, fake timers): nothing
    before the overview is shown, no WebSocket without a login (and a start after it), the
    debounced refresh after software events and the fast `status.json` poll that picks up the
    new installation set, unknown names, a missing daemon, inert outside `configuring` (no data
    files, no WebSocket), the 5 s → 60 s reconnect backoff and the stop after a logout, the
    disconnect while the page is hidden, and the refresh when the overview is shown again.
  - e2e on the VM (`ui-extension`, M5a gate, changed in M6): no summary on the login page; the
    summary appears after the login and ends the Software card's body, with Agama's six cards
    and no card of its own, and without a link; a `PATCH` of the selection
    shows up, and so does the installation set that belongs to it (the line must match the set
    the daemon published, at most 2 s later); an unknown name is reported in bold; after
    navigating to `#/software` and back the summary is there once, with a change made
    meanwhile; once Agama is idle, the Software page section's "Change packages" link opens
    the package selector; no console errors or warnings. The config is restored with `PUT`.
    The Software page (M6): the section follows "Additional patterns" in the grid, lists the
    selection with the unknown name, shows the empty state with its link for an empty
    selection, and ten of twelve names with "…and 2 more" and the "Change packages" link.
  - **Anchor check in CI:** the `agama-anchors` job of `ci.yml` checks out the latest
    `agama-project/agama` (`web/src` only) and runs `scripts/check-agama-anchors.mjs`: the grid
    class and the Software card in `InstallationSettings.tsx`, `SOFTWARE.root` and its
    `"/software"` path, the hash router, `agm-summary`, `agm-summary__body` and the `h3` title in
    `Summary.tsx`, `</head>` in `index.html`, and for the
    Software page section the patterns link (`PATHS.patternsSelection`,
    `"/software/patterns/select"`) and the `<Grid hasGutter>` with `<GridItem lg={6}>` sections
    in `SoftwarePage.tsx`. `ci.yml`
    also runs weekly, so upstream changes are noticed between pushes. The same check runs in the
    unit tests against `sources/agama/` when it is present.
- **REST API and gateway:**
  - REST API: every kind of file, 404 before the first generation and for paths outside the pattern
    (`..`, encoded characters, hidden and `.tmp` files), 405 for other methods, the socket's mode, and
    the end of the server when the data is released.
  - Gateway against a mock Agama and a mock daemon socket: 401 without a login and no
    request to the daemon; no `Cookie` or `Authorization` sent to the daemon; 503 without it; `Host`,
    `Origin`, repeated headers and binary bodies unchanged; large uploads and downloads streamed with
    constant memory; WebSocket messages in both directions and both ways of closing it; 308 for a
    client that is not local; the retry of a refused connection and no repetition of a sent request;
    502; no secrets in the log.
  - Changed HTML: `/` with and without gzip and conditional headers, a missing `</head>`, a missing
    `ui-extension.js`.
  - `gateway-setup.sh`: every failed check of §6a.2 changes nothing; the sockets with and without remote
    access and IPv6; the drop-in made from Agama's real unit file (`sources/agama/`); a second run.
  - `bootstrap.sh` with stubbed commands: the order of the steps, no restart when a check fails or the
    download failed, no restart in a second run, `inst.solver_testcase` given at boot is kept.
  - Page and extension: 401 and 503 for data files.
  - **All existing browser checks run through the gateway** (they use `https://localhost` in Firefox). Also:
    the data needs a login, and `rpm -V agama-web-ui` reports no changed file.
  - `gateway-failure` on the VM: `kill -9` during requests, and a gateway that fails at every start for a
    minute and is then repaired. The sockets must stay open, waiting requests of Firefox, the CLI and a
    remote client must be answered afterwards, and the times are measured (§9).
  - The restart by `bootstrap.sh` on the VM (manual, resets the installer), with `inst.install=0`: a
    profile with three pre-scripts through `inst.auto` and through `agama config load`; the result must be
    the one of §2.17, with the local browser logged in and the bootstrap entry removed (§6.7).
  - Boot tests with `inst.dud=` (manual): default, from another machine over IPv4 and IPv6, with the
    installer's addresses shown on the console; `inst.remote=0`, not reachable from another machine;
    `ipv6.disable=1`, and a complete and an unattended installation.
  - **Anchor check in CI** (as for the UI extension): the `addr='…'` parts in
    `agama-web-server.service`, HTTP and HTTPS on one port (`is_ssl_stream()`), the certificate paths,
    the only use of the client's address, and no route below `/api/extensions`.
- **Releasing the data (§6.8):**
  - Integration tests against the mock Agama server: a `StageChanged` to `installing` during a
    reindex aborts it, deletes all files under `--out` and exits with status 0; a daemon started
    while the stage is `installing` exits without writing anything; a lost WebSocket followed by
    a reconnect that reports `installing` triggers the release.
  - e2e on the VM (`install-release`, destructive, run only on request): after starting the
    installation, `/run/agama-package-selector` is gone and `systemctl is-active
agama-package-selector` reports `inactive` within 5 s; no process holds a deleted data file
    open (the "shared" value of `free -m` is printed only, see §2.12);
    a request for `status.json` returns 503; the page shows the installation notice, which
    mentions the discarded draft. Measured in §2.12.
  - e2e on the VM: a reindex triggered by adding a repository leaves the root's copy-on-write
    usage (`dmsetup status live-rw`) growing by less than 1 MB (other processes write there too).
  - Crash test: `kill -9` of the daemon in `configuring` restarts it, and the data is still
    present (no reindex needed).
- **Benchmarks:** search latency and page load with `search-bench` (above); daemon reindex time
  and memory on the VM as defined in §9: peak RSS of the
  reindex child, `memory.peak` of the unit, and idle `RssAnon` of the daemon after at least 5
  reindexes. Also `bench/reindex.mjs` on the fixture and the synthetic 158k-variant root, and
  `bench/repeat.ts` for growth across reindexes in one process. Search on the synthetic
  158k-row index is checked in the Node unit tests.

---

## 15. Milestones

| #           | Content                                                                                                                                                                                                                                                                                                             | Exit criteria                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| M0 ✓        | Spikes: does `ServeDir` serve `.gz` without the plain file; Node and zstd on Leap 16 / SLE 16 images; desktop-size estimate timing; SLE repo URL shapes; `solver.result` after a failed solve, and whether it lists `pattern:`/`product:` lines; size of one data generation for Tumbleweed (against the §5 budget) | **Done 2026-12-20**, findings in §2.8. Still to check on a registered SLE 16.1 system: the repository URLs (§2.8.4)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| M1 ✓        | Daemon: repo discovery, streaming scanner, index/details/patterns/product writer, status, polling + WS, `--once`, tmpfs output + symlink, release on stage change (§6.8)                                                                                                                                            | **Done 2026-12-20**, findings in §2.9. 209 tests pass; VM reindex 2.0–2.3 s, 205–209 MB peak. Release on a real installation measured with M3 (§2.12): data gone after 110 ms                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| M2 ✓        | Page: login, data loading, virtualized table, search worker, filters, details drawer                                                                                                                                                                                                                                | **Done 2026-12-20**, findings in §2.10. Search p95 6–8 ms in the VM's Firefox; 246 tests pass; `smoke` passes on the VM                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| M3 ✓        | Selection draft, review, apply/rebase, issues, used space, installation notice                                                                                                                                                                                                                                      | **Done 2026-12-20**, findings in §2.11. `select-apply` passes on the VM (apply 0.4–0.9 s); 267 tests pass. `install-release` on a real installation passes the release checks (§2.12)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| M4 ✓        | Installation set: exact mode (`solver.result`) + zypper fallback; labels, summary, pattern/product labels                                                                                                                                                                                                           | **Done 2026-12-20**, findings in §2.13. `install-set` passes on the VM in both modes: 306–372 ms exact, 608–1371 ms estimate; the estimate finds 836 of 877 packages (−9 % vs Agama); 292 tests pass                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| M5 ✓        | Packaging: release build, GitHub Actions release workflow, DUD RPM, bootstrap pre-script + tarball, local-hosting docs                                                                                                                                                                                              | Fresh VM booted with `inst.dud=` pointing to (a) a GitHub release and (b) a LAN server gives a working page; the same for the profile snippet. **2026-12-21**, findings in §2.14: the profile snippet (URL and inline) works on the VM, the DUD payload applied with the DUD script's steps starts at boot as a `multi-user.target` dependency; 303 tests pass. A real boot with `inst.dud=` works, and the first run of the release workflow succeeded (GitHub release and GitHub Pages URLs)                                                                                                                                                                                                                     |
| M5a ✓       | Agama UI integration: `ui-extension.js`, `index.html` patching in the daemon, anchor CI check                                                                                                                                                                                                                       | The card appears on a fresh VM, survives navigation and apply, and the extension produces no console errors. **2026-12-21**, findings in §2.15: the new daemon patched Agama's untouched `index.html` on the VM, and `ui-extension` passes there (selection after 1.05–1.19 s, a new installation set 218–259 ms after it is published, no console errors), as do the other default browser checks; 345 tests pass. A boot with `inst.dud=` from a build that contains the card passes `ui-extension` too                                                                                                                                                                                                          |
| M6 ✓        | Optional: IndexedDB cache, translations, non-rpm-md fallback, Software-page link (§8.9 item 10)                                                                                                                                                                                                                     | **2026-12-21**, findings in §2.16. Done: **translations** (§12a) and the **Software page section** (§8.9 item 10). On the VM, `ui-extension` passes with the section, and the card, the section and the page follow a switch to German and back; this was repeated with the PatternFly React section (D9) on a freshly booted VM, together with the other default browser checks. The separate "Packages" card was then replaced by a plain-text summary inside Agama's Software card (D10), with all default browser checks passing again. 374 tests pass. Not done: the IndexedDB cache (the index loads in 319–575 ms, under its 1.5 s criterion) and non-rpm-md repositories (not chosen for M6; still in §12) |
| M7 (code ✓) | REST API gateway (§4.2, §6.9, §6a) for all deployments; the pre-script restarts Agama's web server (§7.1); the static data and the `index.html` patch are removed                                                                                                                                                   | **2026-12-25**, findings in §2.18. Open: the checks with a real boot and a complete installation, see below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

**M7 steps.** Steps 2 to 6 are done; 1 and 7 need a boot with `inst.dud=` and a complete installation.

1. **Open – the boot** with the RPM. The order of the units, the drop-in and `daemon-reload` work in a
   transaction on a running system (§2.18). If the real boot does not work, write the drop-in with a systemd
   generator.
2. ✓ The gateway with its tests, the units and `gateway-setup.sh`.
3. ✓ The daemon's REST API; the page and the extension use the new URL (§4.2).
4. ✓ The deployments: RPM, `bootstrap.sh` with the restart, `npm run deploy`, the CI anchor check.
5. ✓ The static delivery is removed: the symlink, the `index.html` patch and its flags, and `inst.remote=0` in
   `boot-options.sh`.
6. ✓ `README.md` (the restart, the login for the data, remote access) and the notice of the page (§8.5) with its translations.
7. **Partly open – the checks of §14 on the VM:** the browser checks, `gateway`, `gateway-failure` and the
   bootstrap script pass. Open: the boot tests, a complete and an unattended installation.

**Exit criteria:** a VM booted with `inst.dud=`, and one with the profile snippet, pass all browser checks
through the gateway; data files return 401 without a login; no Agama file is changed; the limits of §9
are met; an installation finishes, also after `kill -9` of the gateway while it runs; an unattended
installation finishes.

---

## 16. Decisions and open questions

### Decisions (2026-12-20)

| #   | Question                                                    | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Hosting of release artifacts                                | **GitHub releases** of `lslezak/agama-package-selector`, with stable asset names (§7.4), plus the latest RPM and profile snippet on **GitHub Pages** under short URLs for the boot prompt (2026-12-21). Building and hosting in a local network is documented (§7.5).                                                                                                                                                                                    |
| D2  | Source of the installation set                              | **`inst.solver_testcase=1` (exact) whenever it is present, otherwise the zypper dry-run fallback** (§6.4). The choice is automatic; no configuration is needed. Since D11 the DUD RPM turns the option on.                                                                                                                                                                                                                                               |
| D3  | Target products                                             | **Tumbleweed** for now. **Leap 16.1 and newer / SLE 16.1 and newer** on a best-effort basis; Leap 16.0 / SLE 16.0 are not supported (§1, §2.8.2).                                                                                                                                                                                                                                                                                                        |
| D4  | `inst.cors`                                                 | Not needed: the page is served from Agama's own static directory, so it is same-origin.                                                                                                                                                                                                                                                                                                                                                                  |
| D5  | "(Re)start package data service" button in the page         | **No.** The page only explains how to deploy or start the service when `status.json` is missing (§8.8).                                                                                                                                                                                                                                                                                                                                                  |
| D6  | Bootstrap entry in the config                               | **Removed automatically by the daemon** once Agama is idle, to keep exported profiles clean (§6.7).                                                                                                                                                                                                                                                                                                                                                      |
| D7  | Language in v1                                              | **English only**, for both the package selector page and the summary card. The strings go through `_()`/`n_()` helpers, so translations can be added later. **M6 (2026-12-21): translations added**; the page, the card and the section follow Agama's UI language (§12a). Package summaries stay English (§2.16).                                                                                                                                       |
| D8  | RAM used by the generated data                              | **Kept on tmpfs** (`/run/agama-package-selector/data`), because deleting files on the live root frees no RAM. **Deleted when the installation starts**, and the daemon exits (§6.8).                                                                                                                                                                                                                                                                     |
| D9  | Markup of the Software page section (2026-12-21)            | **PatternFly React components**, bundled with the extension's own React into `ui-extension.js`. The script's limit went from 10 KB to 80 KB gzipped (65 KB). The markup then matches Agama's sections without repeating PatternFly's structure by hand (§8.9, §2.16).                                                                                                                                                                                    |
| D10 | Place of the package selection on the overview (2026-12-21) | **Inside Agama's Software card** instead of a "Packages" card of its own: plain-text lines with the number of selected packages, unknown names and the installation set (§8.9). No names and no link: the package selector is reached from the Software page section, so the overview stays a summary. It needs no copied card markup or icons.                                                                                                          |
| D11 | Agama's solver testcase (2026-12-21)                        | **Always on with the DUD RPM**: a oneshot unit adds `inst.solver_testcase=1` to Agama's boot options before Agama starts, unless the option was given at boot (`=0` turns it off). The installation set is then Agama's exact result, at about 2 s per software proposal and one testcase of about 10 MB on tmpfs (§2.6a). The zypper estimate stays as the fallback when no `solver.result` appears, and until M7 for the pre-script deployment (§6.4). |
| D12 | Remote access to the installer (2026-12-23)                 | **Replaced by D15 with M7.** Off by default with the DUD RPM: the same oneshot unit adds `inst.remote=0`, unless an `inst.remote` option was given at boot. The extension is unofficial and its data can be read without a login, so exposing it to the network is the user's decision (`inst.remote=1`). The pre-script deployment does not change it (§10).                                                                                            |
| D13 | Delivery of the package data (2026-12-25)                   | **Through a REST API gateway in front of Agama**, in all deployments (§6a). The data then needs the Agama login, no Agama file is changed, and on-demand queries become possible. The gateway is a separate small service on ports 80 and 443 (D16). The public static files are removed, without a fallback.                                                                                                                                            |
| D14 | Gateway with the pre-script deployment (2026-12-25)         | **The pre-script restarts Agama's web server.** Losing the configuration is accepted and documented (§7.1). In return there is only one way of delivery, and the pre-script deployment gets the exact installation set too.                                                                                                                                                                                                                              |
| D15 | Remote access with the gateway (2026-12-25)                 | **Not changed by the extension:** the DUD RPM no longer adds `inst.remote=0`. The option was mainly added to hide the data, which needs a login now. Users who want it give it at boot (§10).                                                                                                                                                                                                                                                            |
| D16 | Ports of Agama and the gateway (2026-12-25)                 | **Agama's web server is moved to `127.0.0.1:9180`** with a systemd drop-in; the gateway has ports 80 and 443 alone. All clients then behave the same, whichever address they use for `localhost`, and the start order does not decide who gets a port. The price is that nothing reaches Agama without the gateway. systemd restarts it without a limit and keeps the sockets open; a separate fallback was considered and left out (§6a.6).             |

### Open questions

None. The remaining ideas are in §12.

---

## Appendix A – UI extension prototype

The proof of concept that the implementation in `packages/ui-extension` (M5a) started from.
Tested on the VM (agama-web-ui 25+1637, Firefox 161). `index.html` was patched with
`sed -i 's|</head>|<script defer src="packages/ui-extension.js"></script></head>|'`, followed
by `gzip -9 -k -f index.html`. Everything was reverted after the test.

```js
/* agama-package-selector: overview "Packages" card (proof of concept) */
(function () {
  "use strict";
  var ID = "aps-packages-summary";
  var selected = null;

  function softwareCard() {
    var a = document.querySelector('.installation-settings-summary a[href="#/software"]');
    return a ? a.closest(".agm-summary") : null;
  }

  function text() {
    if (selected === null) return ["Individual packages", "Loading…"];
    var n = selected.length;
    return [
      n === 0 ? "No additional packages" : n + (n === 1 ? " package selected" : " packages selected"),
      n === 0 ? "Select individual packages to install" : selected.slice(0, 5).join(", ") + (n > 5 ? ", …" : ""),
    ];
  }

  function render(card) {
    var t = text();
    card.querySelector(".aps-value").textContent = t[0];
    card.querySelector(".aps-desc").textContent = t[1];
  }

  function ensure() {
    try {
      var existing = document.getElementById(ID);
      if (existing) return;
      var sw = softwareCard();
      if (!sw) return;
      var card = sw.cloneNode(true); // same markup and classes as the Software card
      card.id = ID;
      var link = card.querySelector("h3 a");
      link.setAttribute("href", "/packages/");
      link.querySelector(".pf-v6-c-button__text").textContent = "Packages";
      card.querySelectorAll("[data-ouia-component-id]").forEach(function (e) {
        e.removeAttribute("data-ouia-component-id");
      });
      var body = card.querySelector(".agm-summary__body");
      body.innerHTML =
        '<div class="pf-v6-l-flex pf-m-column pf-m-gap-sm">' +
        '<div class="pf-v6-c-content pf-m-editorial"><span class="aps-value"></span></div>' +
        '<small class="pf-v6-u-text-color-subtle text-balance aps-desc"></small></div>';
      render(card);
      sw.after(card);
      refresh();
    } catch (e) {
      console.warn("agama-package-selector extension:", e);
    }
  }

  function refresh() {
    fetch("/api/config")
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (c) {
        if (!c) return;
        selected = (c.software && c.software.packages) || [];
        var card = document.getElementById(ID);
        if (card) render(card);
      })
      .catch(function () {});
  }

  function connect() {
    var ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/ws");
    ws.onmessage = function (m) {
      try {
        var e = JSON.parse(m.data);
        if (e.scope === "software" && /ConfigChanged|ProposalChanged/.test(e.type)) refresh();
      } catch (x) {}
    };
    ws.onclose = function () {
      setTimeout(connect, 5000);
    };
  }

  new MutationObserver(ensure).observe(document.documentElement, { childList: true, subtree: true });
  connect();
})();
```
