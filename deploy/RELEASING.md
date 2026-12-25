# Releasing

A release is a `v<version>` tag. The `Release` workflow (`.github/workflows/release.yml`) builds
the assets in a Tumbleweed container and publishes them as a GitHub release (SPECIFICATION.md
§7.4). The browser checks against a real Agama VM are not part of CI, so they are run by hand
before the release.

## One-time setup

GitHub Pages serves the latest RPM and profile snippet under short URLs
(`https://lslezak.github.io/agama-package-selector/aps.rpm`, `…/profile.json`). The release
workflow deploys the site; the repository needs two settings for that:

- Settings → Pages → Build and deployment → Source: **GitHub Actions**.
- Settings → Environments → `github-pages` → Deployment branches and tags: add a **tag** rule
  `v*`. By default only the default branch may deploy, and the workflow runs for a tag.

## In a fork

The release files point to the repository they are built from, so a fork can publish releases of
its own without changing any code: the addresses come from the GitHub workflow, or from the git
remote `origin` in a local build (SPECIFICATION.md §7.4). A fork needs the one-time setup above,
and its workflows must be enabled on the **Actions** tab. Only the documentation names the
addresses of the original project: replace `lslezak.github.io/agama-package-selector` with
`<owner>.github.io/<repository>`, and `github.com/lslezak/agama-package-selector` with
`github.com/<owner>/<repository>`.

## Checklist

1. **Build locally**, with the checks and the RPM (it still has the old version number):

   ```sh
   npm ci
   npm run release -- --base-url http://<this-machine>:8080/
   ```

2. **Check on a fresh Agama VM** (Tumbleweed live image, rebooted):
   - Serve `dist/release/` (`python3 -m http.server 8080 --directory dist/release`) and boot the
     VM with this boot option, then run `npm run e2e -- --host <vm>`; all checks pass, and
     `install-set` reports `mode: agama-testcase` (the RPM turns on Agama's solver testcase):

     ```
     inst.dud=http://<this-machine>:8080/agama-package-selector.rpm
     ```

   - The console shows the addresses of the installer, and `https://<vm>/` can be opened from another
     machine, over IPv4 and IPv6. After a boot with `inst.remote=0` added, it cannot.
   - `npm run e2e -- --host <vm> gateway-failure`: the installer survives a failing gateway.
   - Reboot the VM without boot options and run
     `agama config load http://<this-machine>:8080/profile-snippet.json` on it, a second time if it
     fails (it restarts Agama's web server). The page works, the browser of the VM is logged in again,
     and `agama config show` no longer contains a `scripts` entry for
     `agama-package-selector`.
   - `npm run e2e -- --host <vm> install-release` (it starts a real installation). **It must finish**, because
     all requests of the installer pass through the gateway.

3. **Release**: only the new version is needed. The working tree must be clean, on `main`:

   ```sh
   npm run new-release <x.y.z>
   ```

   It runs lint and the tests, sets the version in all package files, commits that as
   "Release <x.y.z>", creates the signed tag `v<x.y.z>` and pushes both, together with any commits
   that were not pushed yet. The pushed tag starts the workflow. When something fails before the
   push, the repository is left as it was. `npm run new-release <x.y.z> -- --skip-checks` skips
   lint and the tests.

   A version with a `-` (`<x.y.z>-rc1`) is published as a prerelease and does not update GitHub
   Pages or the `releases/latest` URLs.

4. **After the workflow**: check that the release has the six assets (`agama-package-selector.rpm`,
   `agama-package-selector.tar.zst`, `bootstrap.sh`, `profile-snippet.json`,
   `profile-snippet-inline.json`, `SHA256SUMS`), that
   `https://lslezak.github.io/agama-package-selector/` shows the new version (GitHub Pages may
   cache the old files for up to 10 minutes), and boot a VM with
   `inst.dud=https://lslezak.github.io/agama-package-selector/aps.rpm`.
