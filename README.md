# Agama package selector

[![CI](https://github.com/lslezak/agama-package-selector/actions/workflows/ci.yml/badge.svg)](https://github.com/lslezak/agama-package-selector/actions/workflows/ci.yml)
[![Release](https://github.com/lslezak/agama-package-selector/actions/workflows/release.yml/badge.svg)](https://github.com/lslezak/agama-package-selector/actions/workflows/release.yml)

This is an unofficial extension for the [Agama](https://github.com/agama-project/agama) installer which allows selecting individual packages for installation. It lists every package
of the configured repositories, with search and filters, and adds the packages you choose to
Agama's software selection. It also shows which packages the installation will contain.

<img width="1280" height="800" alt="agama-package-selector" src="https://github.com/user-attachments/assets/43384521-62b7-401e-b68d-994c021b43fc" />

It runs inside the installer: a small daemon indexes the repositories into static files in
`/run` which are linked to the Agama static web server path and then Agama serves the page at `https://<installer>/packages/`. The
**Software** card on the installer's overview page shows the number of selected packages, and
an **Additional packages** section on its Software page lists them and links to the page. Both
follow the installer's language. The package selection is stored in Agama's normal config
(`software.packages`). Agama's programs are not modified: the daemon only adds one script tag to
Agama's `index.html`, which loads these additions.

<img width="1280" height="800" alt="agama-package-selector-details" src="https://github.com/user-attachments/assets/d26b0781-e70c-47b7-950f-57882cafc3eb" />

Supported: openSUSE Tumbleweed; Leap 16.1 and SLE 16.1 or newer. The later systems are not supported. The
installer image must include Node.js 24 or newer (Tumbleweed and 16.1 images do).

## Usage

### With a boot option (recommended)

Add this to the installer's boot command line:

```
inst.dud=https://lslezak.github.io/agama-package-selector/aps.rpm
```

The RPM is applied as a driver update before the installer starts, and the package indexing daemon starts automatically at boot. Then click **Change packages** (or **Select packages**) in the **Additional
packages** section of the installer's Software page.

- **The installer can then be used only locally**: the RPM turns off the remote access
  (`inst.remote=0`). To use the installer from another computer, using an SSH tunnel is recommended, see the [Remote access](#remote-access) section.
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

With this method the remote access stays as it is, see below.

### Remote access

Agama's web server normally accepts connections from the network. With the DUD boot option method the
package selector sets `inst.remote=0` by default, unless an `inst.remote` option was given at boot. The web
server then listens only locally.

To use the installer from another computer, boot with both options and open
`https://<installer>/packages/` (log in with the installer's root password):

```
inst.dud=https://lslezak.github.io/agama-package-selector/aps.rpm inst.remote=1
```

**What `inst.remote=1` means:** everybody who can reach the installer over the network

- can read the data of the package page **without logging in**: the names and packages of the
  configured repositories, the selected product and the packages that will be installed. Access
  tokens and passwords in repository addresses are removed from it.
- can open the installer's login page and try passwords. Whoever knows the root password of the
  installer controls the whole installation, including the disks. Use a strong one, not a
  well-known `live.password=`.
- could pretend to be the installer, because its certificate is self-signed. Compare the
  certificate's fingerprint in the browser with the one on the installer's console before you
  enter the password.

Use it only in a network you trust.

#### SSH tunnel

A safer way to work remotely is an SSH tunnel:
`ssh -L 8443:localhost:443 root@<installer>`, then open `https://localhost:8443/packages/`.

The profile method cannot change the remote access, because Agama reads the option only when it
starts. There, add `inst.remote=0` to the boot options yourself if you can.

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

Both VM commands use SSH as root. Add `--port <port>` when the SSH server of the VM is reachable on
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
