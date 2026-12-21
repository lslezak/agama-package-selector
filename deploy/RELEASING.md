# Releasing

A release is a `v<version>` tag. The `Release` workflow (`.github/workflows/release.yml`) builds
the assets in a Tumbleweed container and publishes them as a GitHub release (SPECIFICATION.md
§7.4). The browser checks against a real Agama VM are not part of CI, so they are run by hand
before tagging.

## One-time setup

GitHub Pages serves the latest RPM and profile snippet under short URLs
(`https://lslezak.github.io/agama-package-selector/aps.rpm`, `…/profile.json`). The release
workflow deploys the site; the repository needs two settings for that:

- Settings → Pages → Build and deployment → Source: **GitHub Actions**.
- Settings → Environments → `github-pages` → Deployment branches and tags: add a **tag** rule
  `v*`. By default only the default branch may deploy, and the workflow runs for a tag.

## Checklist

1. **Version**: set the new version in all package files (it must be the same everywhere):

   ```sh
   npm version <x.y.z> --workspaces --include-workspace-root --no-git-tag-version
   ```

2. **Build locally**, with the checks and the RPM:

   ```sh
   npm ci
   npm run release -- --base-url http://<this-machine>:8080/
   ```

3. **Check on a fresh Agama VM** (Tumbleweed live image, rebooted):
   - Serve `dist/release/` (`python3 -m http.server 8080 --directory dist/release`) and boot the
     VM with this boot option, then run `npm run e2e -- --host <vm>`; all checks pass, and
     `install-set` reports `mode: agama-testcase` (the RPM turns on Agama's solver testcase):

     ```
     inst.dud=http://<this-machine>:8080/agama-package-selector.rpm
     ```

   - Reboot the VM without boot options and run
     `agama config load http://<this-machine>:8080/profile-snippet.json` on it. The page works,
     and `agama config show` no longer contains a `scripts` entry for
     `agama-package-selector`.
   - Optionally, `npm run e2e -- --host <vm> install-release` (it starts a real installation).

4. **Commit and tag**:

   ```sh
   git commit -am "Release <x.y.z>"
   git tag -s v<x.y.z> -m "Release <x.y.z>"
   git push origin main v<x.y.z>
   ```

   The workflow fails if the tag does not match `package.json`.

   A tag with a `-` (`v<x.y.z>-rc1`) is published as a prerelease and does not update GitHub
   Pages or the `releases/latest` URLs.

5. **After the workflow**: check that the release has the six assets (`agama-package-selector.rpm`,
   `agama-package-selector.tar.zst`, `bootstrap.sh`, `profile-snippet.json`,
   `profile-snippet-inline.json`, `SHA256SUMS`), that
   `https://lslezak.github.io/agama-package-selector/` shows the new version (GitHub Pages may
   cache the old files for up to 10 minutes), and boot a VM with
   `inst.dud=https://lslezak.github.io/agama-package-selector/aps.rpm`.
