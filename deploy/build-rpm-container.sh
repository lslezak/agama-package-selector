#!/bin/sh
# Builds the RPM step of `npm run release` in a Tumbleweed container, for machines without
# rpmbuild (SPECIFICATION.md §7.4). Run it after `npm run release -- --no-rpm`:
#
#   deploy/build-rpm-container.sh [<version>]
#
# It uses podman, or docker when podman is not installed, and writes
# dist/release/agama-package-selector.rpm (and updates SHA256SUMS).
set -eu

cd "$(dirname "$0")/.."
version=${1:-$(node -p 'require("./package.json").version')}
url=$(node --input-type=module -e 'import { projectUrl } from "./scripts/lib/project-url.mjs"; console.log(projectUrl())')
staging=dist/release-staging
[ -d "$staging" ] || { echo "run 'npm run release -- --no-rpm' first" >&2; exit 1; }
engine=$(command -v podman || command -v docker || true)
[ -n "$engine" ] || { echo "neither podman nor docker is installed" >&2; exit 1; }

"$engine" run --rm -v "$PWD:/src:Z" -w /src registry.opensuse.org/opensuse/tumbleweed:latest sh -c "
  set -e
  zypper --non-interactive --quiet install --no-recommends rpm-build >/dev/null
  rpmbuild -bb --define '_topdir /tmp/rpm' --define '_aps_version $version' \
    --define '_aps_staging /src/$staging' \
    --define '_aps_url $url' deploy/agama-package-selector.spec
  cp /tmp/rpm/RPMS/noarch/agama-package-selector-$version-*.noarch.rpm dist/release/agama-package-selector.rpm
"
(cd dist/release && sha256sum -- * | grep -v ' SHA256SUMS$' > SHA256SUMS.tmp && mv SHA256SUMS.tmp SHA256SUMS)
echo "dist/release/agama-package-selector.rpm"
