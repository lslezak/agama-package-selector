# M0 spikes

Throw-away measurement code for milestone M0. The results are recorded in
`SPECIFICATION.md` §2.8; nothing here is part of the build.

## `gen-size.mjs` – size of one data generation (§2.8.6)

Builds `index.json`, the 256 detail shards and `patterns.json` in the formats of §5.3–5.5 from
rpm-md primary files, writes them gzipped only, and prints sizes, timings and peak RSS. It parses
whole buffers (not streaming), so it needs a lot of memory for large repositories.

```sh
# local fixture
node spikes/m0/gen-size.mjs /tmp/gen "oss=$(ls repodata/*-primary.xml)" --level=6

# on the Agama VM (Tumbleweed: three repositories from the raw cache)
cd /run/agama/zypp/var/cache/zypp/raw
node gen-size.mjs /run/m0gen $(for a in *; do echo "$a=$PWD/$(ls $a/repodata/*primary.xml*)"; done) --level=6
rm -rf /run/m0gen

# options: --no-deps (no requires/recommends/supplements/provides), --level=N (gzip level),
#          --archs=noarch,x86_64,i586,i686 (arch filter)
```

Node ≥ 22.15 is needed (zstd in `zlib`). The supported products ship Node 24 or newer.
