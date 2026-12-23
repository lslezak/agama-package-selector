// Vite build of the page (SPECIFICATION.md §8.1, §7.3).
//
//   npm run dev -w packages/web                  # AGAMA_HOST=192.168.1.117 by default
//   npm run build -w packages/web                # → dist/, with .gz siblings

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { poCatalogPlugin } from "../../scripts/lib/i18n.mjs";
import { projectUrl } from "../../scripts/lib/project-url.mjs";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };
const agama = `https://${process.env.AGAMA_HOST ?? "192.168.1.117"}`;

/** Writes a .gz sibling for every text asset: Agama's ServeDir serves those (§2.8.1). */
function gzipAssets(): Plugin {
  let outDir = "dist";
  return {
    name: "aps-gzip-assets",
    apply: "build",
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const walk = (dir: string) => {
        for (const f of readdirSync(dir)) {
          const p = path.join(dir, f);
          if (statSync(p).isDirectory()) walk(p);
          else if (/\.(html|js|css|svg|json|map)$/.test(f))
            writeFileSync(`${p}.gz`, gzipSync(readFileSync(p), { level: 9 }));
        }
      };
      walk(path.resolve(outDir));
    },
  };
}

/**
 * Puts the page's stylesheet before Agama's index.css (§8.5): both contain PatternFly, and Agama's
 * tokens and overrides must win. (The dev server adds the page's styles last, so there the page
 * looks more like plain PatternFly.)
 */
function ownStylesFirst(): Plugin {
  return {
    name: "aps-own-styles-first",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html) {
        const own = /\s*<link rel="stylesheet"[^>]* href="\.\/assets\/[^>]*>/.exec(html)?.[0];
        const agama = '<link rel="stylesheet" href="../index.css" />';
        if (!own || !html.includes(agama)) throw new Error("index.html: cannot order the stylesheets");
        return html.replace(own, "").replace(agama, `${own.trim()}\n    ${agama}`);
      },
    },
  };
}

export default defineConfig(({ command }) => ({
  // Relative in the build, so the page works under /packages/ (and anywhere else); the dev
  // server serves it at /packages/ like Agama does, so that data/ resolves the same way.
  base: command === "build" ? "./" : "/packages/",
  plugins: [poCatalogPlugin() as Plugin, react(), ownStylesFirst(), gzipAssets()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version), __PROJECT_URL__: JSON.stringify(projectUrl()) },
  build: { target: "es2022", sourcemap: false, chunkSizeWarningLimit: 2000 },
  worker: { format: "es" },
  server: {
    proxy: {
      "/api": {
        target: agama,
        secure: false,
        ws: true,
        changeOrigin: true,
        // Agama's WebSocket rejects foreign origins (§2.6b).
        configure: (proxy) => proxy.on("proxyReqWs", (req) => req.setHeader("origin", agama)),
      },
      "/packages/data": { target: agama, secure: false, changeOrigin: true },
      "/assets/appearance": { target: agama, secure: false, changeOrigin: true },
      "/index.css": { target: agama, secure: false, changeOrigin: true },
      "/fonts": { target: agama, secure: false, changeOrigin: true },
    },
  },
}));
