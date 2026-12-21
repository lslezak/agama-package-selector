// Product information from Agama's products.d (SPECIFICATION.md §5.6).
//
// Mirrors agama-utils/src/products.rs: a product file may define modes; the selected mode (or the
// first one when none is selected) is merged into the product's software section. Lists are
// appended (mode entries first), and base_product is taken from the mode when it sets one.

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import type { ProductInfo } from "@aps/shared";
import { log } from "./log.ts";

export const DEFAULT_PRODUCTS_DIR = "/usr/share/agama/products.d";

interface SoftwareYaml {
  mandatory_packages?: unknown;
  optional_packages?: unknown;
  mandatory_patterns?: unknown;
  optional_patterns?: unknown;
  base_product?: unknown;
  kernel?: unknown;
}

interface ProductYaml {
  id?: unknown;
  software?: SoftwareYaml;
  modes?: { id?: unknown; software?: SoftwareYaml }[];
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export function productFromYaml(doc: ProductYaml, mode?: string): ProductInfo | undefined {
  if (typeof doc.id !== "string") return undefined;
  const modes = Array.isArray(doc.modes) ? doc.modes : [];
  const selected = mode ? modes.find((m) => m.id === mode) : modes[0];
  if (mode && !selected) {
    log.warn(`product ${doc.id} has no mode ${mode}`);
  }
  const base = doc.software ?? {};
  const over = selected?.software ?? {};
  const list = (key: keyof SoftwareYaml) => [...strings(over[key]), ...strings(base[key])];
  const baseProduct = typeof over.base_product === "string" ? over.base_product : base.base_product;
  const kernel = typeof over.kernel === "string" ? over.kernel : base.kernel;
  return {
    id: doc.id,
    ...(selected && typeof selected.id === "string" ? { mode: selected.id } : {}),
    ...(typeof baseProduct === "string" ? { baseProduct } : {}),
    mandatoryPackages: list("mandatory_packages"),
    optionalPackages: list("optional_packages"),
    mandatoryPatterns: list("mandatory_patterns"),
    optionalPatterns: list("optional_patterns"),
    kernel: typeof kernel === "string" ? kernel : "kernel-default",
  };
}

/** Finds the product with this id in a products.d directory. */
export async function loadProduct(dir: string, id: string, mode?: string): Promise<ProductInfo | undefined> {
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith(".yaml") || f.endsWith(".yml")).sort();
  } catch (e) {
    log.warn(`cannot read ${dir}: ${String(e)}`);
    return undefined;
  }
  for (const f of files) {
    let doc: ProductYaml;
    try {
      doc = parse(await readFile(path.join(dir, f), "utf8")) as ProductYaml;
    } catch (e) {
      log.warn(`cannot parse ${f}: ${String(e)}`);
      continue;
    }
    if (doc?.id === id) return productFromYaml(doc, mode);
  }
  log.warn(`product ${id} not found in ${dir}`);
  return undefined;
}

/** File name "product-<hash>.json" (without .gz); the hash covers the content. */
export function productFileName(product: ProductInfo): string {
  const hash = createHash("sha256").update(JSON.stringify(product)).digest("hex").slice(0, 12);
  return `product-${hash}.json`;
}
