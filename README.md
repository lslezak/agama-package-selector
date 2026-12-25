# Agama package selector

[![CI](https://github.com/lslezak/agama-package-selector/actions/workflows/ci.yml/badge.svg)](https://github.com/lslezak/agama-package-selector/actions/workflows/ci.yml)
[![Release](https://github.com/lslezak/agama-package-selector/actions/workflows/release.yml/badge.svg)](https://github.com/lslezak/agama-package-selector/actions/workflows/release.yml)

This is an unofficial extension for the [Agama](https://github.com/agama-project/agama) installer which allows selecting individual packages for installation. It lists every package
of the configured repositories, with search and filters, and adds the packages you choose to
Agama's software selection. It also shows which packages the installation will contain.

<img width="1280" height="800" alt="agama-package-selector" src="https://github.com/user-attachments/assets/43384521-62b7-401e-b68d-994c021b43fc" />

It runs inside the installer, at `https://<installer>/packages/`. A small daemon indexes the repositories, and
a gateway in front of Agama's web server adds the package data to Agama's REST API. The
**Software** card on the installer's overview page shows the number of selected packages, and
an **Additional packages** section on its Software page lists them and links to the page. Both
follow the installer's language. The package selection is stored in Agama's normal config
(`software.packages`).

No file of Agama is modified, but **all communication with the installer passes through the gateway**: it
takes over the ports 80 and 443 and moves Agama's web server to a local port. It checks every login with Agama
and adds one script tag to Agama's page, which loads these additions.

<img width="1280" height="800" alt="agama-package-selector-details" src="https://github.com/user-attachments/assets/d26b0781-e70c-47b7-950f-57882cafc3eb" />

Supported: openSUSE Tumbleweed; Leap 16.1 and SLE 16.1 or newer. The later systems are not supported. The
installer image must include Node.js 24 or newer (Tumbleweed and 16.1 images do).

## Usage

### With a boot option (recommended)

Add this to the installer's boot command line:

```
inst.dud=https://lslezak.github.io/agama-package-selector/aps.rpm
```

The RPM is applied as a driver update before the installer starts, and the package selector starts automatically at boot. Then click **Change packages** (or **Select packages**) in the **Additional
packages** section of the installer's Software page.

- The DUD RPM also turns on Agama's solver testcase (`inst.solver_testcase=1`), so the page shows the
  exact list of packages the installation will contain. Booting with `inst.solver_testcase=0`
  turns it off; then the list is estimated with simulated `zypper` calls, which misses some storage and boot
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

**The script restarts Agama's web server**, because the gateway has to take over its ports. This has
consequences:

- **The configuration made so far is lost**, so load the snippet first, before you configure anything.
- With the `inst.auto=` boot option Agama loads the profile again by itself. With `agama config load` or
  the web interface the command can fail with "Unauthorized" or a closed connection: **load the profile a second
  time** then.
- Everybody has to log in again, except in the browser of the installer itself.
- Pre-scripts that already ran are not repeated.

Do not use the package selector for unattended installations: it has no use there, and the installation would
depend on the gateway.

### Remote access

The package selector does not change the remote access. By default Agama's web server accepts connections
from the network, so you can open `https://<installer>/packages/` on another computer and log in with the
installer's root password.

Everybody who can reach the installer over the network

- can open its login page and try passwords. Whoever knows the root password of the
  installer controls the whole installation, including the disks. Use a strong one, not a
  well-known `live.password=`.
- could pretend to be the installer, because its certificate is self-signed. Compare the
  certificate's fingerprint in the browser with the one on the installer's console before you
  enter the password.

The package data (the repositories, the selected product and the packages that will be installed) can be read
only after logging in.

To turn the remote access off, add `inst.remote=0` to the boot options. The installer can then still be used
through an SSH tunnel: `ssh -L 8443:localhost:443 root@<installer>`, then open
`https://localhost:8443/packages/`.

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
npm run deploy -- --host <agama-vm>    # copy everything to a test VM and start it
npm run e2e -- --host <agama-vm>       # browser checks on the VM
npm run release                        # release files in dist/release/
```

The first `npm run deploy` to a VM restarts Agama's web server, which resets the installer. Both VM commands
use SSH as root. Add `--port <port>` when the SSH server of the VM is reachable on
another port than 22, for example `--host localhost --port 2222` with a port forwarding.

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

There are translations for all languages of Agama's language menu. They were machine-translated
(with Agama's own terms where it has them) and not yet reviewed by native speakers, so corrections
are welcome.

## Releasing a new version

See [deploy/RELEASING.md](deploy/RELEASING.md).

## License

GPL-2.0-only, see [LICENSE](LICENSE). The bundled third-party code is listed in
`THIRD-PARTY-NOTICES.txt`, which is part of every release.
