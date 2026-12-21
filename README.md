# Agama package selector

A page for the [Agama](https://github.com/agama-project/agama) installer that lists every package
of the configured repositories, with search and filters, and adds the packages you choose to
Agama's software selection. It also shows which packages the installation will contain.

It runs inside the installer: a small daemon indexes the repositories into static files in
`/run`, and Agama's own web server serves the page at `https://<installer>/packages/`. The
**Software** card on the installer's overview page shows the number of selected packages, and
an **Additional packages** section on its Software page lists them and links to the page. Both
follow the installer's language. The package selection is stored in Agama's normal config
(`software.packages`). Agama's programs are not modified: the daemon only adds one script tag to
Agama's `index.html`, which loads these additions.

Supported: openSUSE Tumbleweed; Leap 16.1 and SLE 16.1 or newer on a best-effort basis. The
installer image must include Node.js 24 or newer (Tumbleweed and 16.1 images do).

## Usage

### With a boot option (recommended)

Add this to the installer's boot command line:

```
inst.dud=https://lslezak.github.io/agama-package-selector/aps.rpm
```

The RPM is applied as a driver update before the installer starts, and the daemon starts with
the system. Then click **Change packages** (or **Select packages**) in the **Additional
packages** section of the installer's Software page, or open
`https://<installer>/packages/` (log in with the installer's root password).

- The RPM also turns on Agama's solver testcase (`inst.solver_testcase=1`), so the page shows the
  exact list of packages the installation will contain. Booting with `inst.solver_testcase=0`
  turns it off; then the list is estimated with zypper, which misses some storage and boot
  loader packages. The estimate is also used when Agama does not save the testcase.
- `aps.rpm` on GitHub Pages is always the latest release. To use a specific version, use
  `https://github.com/lslezak/agama-package-selector/releases/download/v<version>/agama-package-selector.rpm`.
- `https://lslezak.github.io/agama-package-selector/` shows these instructions.

### With a profile (no boot options)

If the boot command line cannot be changed, load the profile snippet, which adds a pre-script
that installs and starts the package selector:

```sh
agama config load https://lslezak.github.io/agama-package-selector/profile.json
```

or merge the content of `profile-snippet.json` into your own profile. `agama config load`
replaces the whole `scripts.pre` list, so merge the entry by hand if your profile has
pre-scripts of its own. The package selector removes its entry from the config again once it
runs, so profiles exported later do not contain it.

### Without internet access

Build the release files, or download them from a release, and serve them in the local network:
see [deploy/LOCAL-HOSTING.md](deploy/LOCAL-HOSTING.md).

## When the installation starts

The package list is deleted and the daemon stops as soon as the installation begins, so the
installation gets the memory back. The page then only says that the selection cannot be changed
any more.

## Development

```sh
npm ci
npm test               # unit and component tests
npm run lint
npm run build
npm run deploy -- --host <agama-vm>    # copy the page and the daemon to a test VM
npm run e2e -- --host <agama-vm>       # browser checks on the VM
npm run release                        # release files in dist/release/
```

The design, the data formats and the measurements are described in
[SPECIFICATION.md](SPECIFICATION.md).

## Translations

The texts are translated with gettext. `po/agama-package-selector.pot` is the template;
translations go to `po/<language>.po` (`de.po`, `pt_BR.po`, `zh_CN.po`, …, named like Agama's
locales without the region where it is not needed). Start a new language with
`msginit -l <language> -i po/agama-package-selector.pot -o po/<language>.po`. After changing
texts in the code, `npm run i18n` updates the template and merges it into the existing `.po`
files (with `msgmerge`, when installed); the tests fail while the template is out of date. Fuzzy
and untranslated messages are shown in English.

## Releasing a new version

See [deploy/RELEASING.md](deploy/RELEASING.md).

## License

GPL-2.0-only, see [LICENSE](LICENSE). The bundled third-party code is listed in
`THIRD-PARTY-NOTICES.txt`, which is part of every release.
