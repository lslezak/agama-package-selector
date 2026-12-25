# Hosting the package selector in a local network

For installers without internet access, or to test a build that is not released. See also
SPECIFICATION.md §7.5.

## 1. Get the release files

**Build them** on any Linux machine with Node.js 24 or newer:

```sh
git clone https://github.com/lslezak/agama-package-selector.git
cd agama-package-selector
npm ci
npm run release -- --base-url http://<lan-host>:8080/
```

The files are written to `dist/release/`. The RPM needs `rpmbuild` (package `rpm-build`). Without
it, use `npm run release -- --base-url … --no-rpm` and then `deploy/build-rpm-container.sh`,
which builds the RPM in a Tumbleweed container with podman or docker.

The base URL is only written into `bootstrap.sh` and the profile snippets. The RPM does not
depend on it.

**Or download them** from a [GitHub release](https://github.com/lslezak/agama-package-selector/releases)
on a machine with internet access. The RPM can be used unchanged. `bootstrap.sh` and
`profile-snippet.json` point to GitHub, so build them yourself for the profile method.

## 2. Serve them

Any static HTTP or HTTPS server that the installer can reach works:

- ad hoc, on the build machine: `python3 -m http.server 8080 --directory dist/release` or
  `npx serve -l 8080 dist/release`;
- permanently: copy the files into the document root of an existing nginx or Apache server;
- a PXE/TFTP server: the boot option method also accepts `tftp://` URLs.

## 3. Use them

**Boot option** (recommended): boot the installer with

```
inst.dud=http://<lan-host>:8080/agama-package-selector.rpm
```

See [Remote access](../README.md#remote-access) for using it from another computer.

Add `inst.dud_insecure=1` for an HTTPS server whose certificate the installation medium does
not trust.

**Profile**: on the installer, run

```sh
agama config load http://<lan-host>:8080/profile-snippet.json
```

or merge the snippet into your profile. `agama config load` replaces the whole `scripts.pre`
list, so merge the entry by hand if your profile has pre-scripts of its own. The script restarts Agama's
web server: the configuration is lost, and if the command fails, run it a second time (see the
[README](../README.md#with-a-profile-no-boot-options)).

## 4. Fully offline

Put `agama-package-selector.rpm` on a USB stick, or on a disk with a filesystem label, and boot
with `inst.dud=usb:///agama-package-selector.rpm` or
`inst.dud=label://<LABEL>/agama-package-selector.rpm`.

For the profile method without a server, build with a base URL of the same kind, for example
`npm run release -- --base-url label://<LABEL>/`, copy `agama-package-selector.tar.zst` to that
medium, and load `profile-snippet-inline.json`. It contains the bootstrap script itself instead
of its URL, and the script fetches the tarball with `agama download`.

## 5. Check

Look for the **Additional packages** section on the installer's Software page, open
`https://<installer>/packages/` and log in with the installer's root
password, or run
`systemctl status agama-package-selector agama-package-selector-gateway` on the installer. The bootstrap script's output is in
`/run/agama/scripts/pre/agama-package-selector.stdout`.

Agama runs a pre-script only once: loading the profile again after a failed run does nothing.
To retry, remove that `.stdout` file first. A SHA-256 mismatch means the files were built without
`--base-url` pointing to your server (the script then downloads the GitHub release's tarball).
