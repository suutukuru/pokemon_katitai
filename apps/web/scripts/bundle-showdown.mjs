/* global console, process */
// Bundle pokemon-showdown's battle engine (MIT) for the browser: `src/vendor/showdown.js`.
//
// Showdown loads its data at run time with computed paths (`require(basePath + "moves")`) and
// lists the mod folders with `fs`. Here every data file the Champions format needs is imported
// statically into a table, and those dynamic loads read from the table instead. Only the base
// data, the format list and the mods named in MODS are included (learnsets, Pokémon GO data and
// text descriptions are not needed for battles and are left out).
import { build } from "esbuild";
import { mkdirSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const PS = dirname(require.resolve("pokemon-showdown/package.json"));
const OUT = join(here, "../src/vendor/showdown.js");
/** mods the bundled formats use (the Champions formats live in "champions") */
const MODS = ["champions"];
const BASE_FILES = [
  "abilities",
  "aliases",
  "conditions",
  "formats-data",
  "items",
  "moves",
  "natures",
  "pokedex",
  "rulesets",
  "scripts",
  "tags",
  "typechart",
];
const MOD_FILES = [
  "abilities",
  "conditions",
  "formats-data",
  "items",
  "moves",
  "pokedex",
  "rulesets",
  "scripts",
  "typechart",
];

const exists = (p) => {
  try {
    require.resolve(p);
    return true;
  } catch {
    return false;
  }
};
// virtual path (as Showdown computes it, with __dirname = /ps/sim) → real file
const table = [];
for (const f of BASE_FILES) table.push([`/ps/data/${f}`, join(PS, "dist/data", f + ".js")]);
for (const mod of MODS)
  for (const f of MOD_FILES) {
    const real = join(PS, "dist/data/mods", mod, f + ".js");
    if (exists(real)) table.push([`/ps/data/mods/${mod}/${f}`, real]);
  }
table.push(["/ps/config/formats", join(PS, "dist/config/formats.js")]);

const entry = `
${table.map(([, real], i) => `import * as m${i} from ${JSON.stringify(real)};`).join("\n")}
const files = { ${table.map(([v], i) => `${JSON.stringify(v)}: m${i}`).join(", ")} };
globalThis.__psData = (p) => {
  const parts = [];
  for (const s of String(p).replace(/\\.js$/, "").split("/")) {
    if (s === "..") parts.pop();
    else if (s && s !== ".") parts.push(s);
  }
  // descriptions (data/text/*) are not bundled: empty tables, so a description is just missing
  if (parts[1] === "data" && parts[2] === "text") return new Proxy({}, { get: () => ({}) });
  const m = files["/" + parts.join("/")];
  if (!m) { const e = new Error("not bundled: " + p); e.code = "MODULE_NOT_FOUND"; throw e; }
  return m.default || m;
};
// every mod's name (formats check their mod exists); only MODS have data bundled
globalThis.__psMods = ${JSON.stringify(readdirSync(join(PS, "dist/data/mods")).sort())};
`;

const shims = {
  name: "showdown-browser",
  setup(b) {
    b.onResolve({ filter: /^psentry$/ }, () => ({ path: "psentry", namespace: "ps" }));
    b.onLoad({ filter: /.*/, namespace: "ps" }, () => ({
      contents: `import "psdata"; import { Battle } from ${JSON.stringify(join(PS, "dist/sim/battle.js"))}; import { Dex } from ${JSON.stringify(join(PS, "dist/sim/dex.js"))}; export { Battle, Dex }; export default { Battle, Dex };`,
      resolveDir: here,
    }));
    b.onResolve({ filter: /^psdata$/ }, () => ({ path: "psdata", namespace: "psdata" }));
    b.onLoad({ filter: /.*/, namespace: "psdata" }, () => ({ contents: entry, resolveDir: here }));
    // Node built-ins: fs lists the bundled mods, path joins virtual paths, util gives the inspect
    // symbol; the rest (server-only: processes, network, SQL) are never called in a battle
    const SHIMS = {
      fs: "export function readdirSync() { return globalThis.__psMods; } export function existsSync() { return false; } export default { readdirSync, existsSync };",
      path: `export function resolve(...xs) { return xs.join("/"); } export function join(...xs) { return xs.join("/"); } export function dirname(p) { return p.replace(/\\/[^/]*$/, ""); } export default { resolve, join, dirname };`,
      util: "export const inspect = { custom: Symbol.for('nodejs.util.inspect.custom') }; export default { inspect };",
    };
    b.onResolve({ filter: /^(node:)?[a-z_]+$/ }, (a) => {
      const name = a.path.replace(/^node:/, "");
      if (
        [
          "fs",
          "path",
          "util",
          "crypto",
          "child_process",
          "net",
          "http",
          "https",
          "cluster",
          "os",
          "url",
          "zlib",
          "stream",
          "events",
          "repl",
          "worker_threads",
          "dns",
          "tls",
          "assert",
          "buffer",
          "querystring",
          "string_decoder",
          "timers",
          "v8",
          "vm",
        ].includes(name)
      )
        return { path: name, namespace: "node-shim" };
      return undefined;
    });
    b.onLoad({ filter: /.*/, namespace: "node-shim" }, (a) => ({
      contents: SHIMS[a.path] ?? "export default {};",
    }));
    // third-party packages Showdown's server library uses (mail, …): never used by Battle
    b.onResolve({ filter: /^[@a-z]/ }, (a) => {
      if (/pokemon-showdown[\\/]dist[\\/]lib[\\/]/.test(a.importer) && !a.path.startsWith("."))
        return { path: a.path, namespace: "node-shim" };
      return undefined;
    });
    // server-only parts of Showdown's lib (never used by Battle)
    b.onLoad({ filter: /dist[\\/]lib[\\/](process-manager|sql|net|repl|fs)\.js$/ }, () => ({
      contents: "module.exports = {};",
      loader: "js",
    }));
    // dynamic data loads → the table
    b.onLoad({ filter: /dist[\\/]sim[\\/](dex|dex-formats|teams)\.js$/ }, async (a) => {
      const fs = await import("node:fs/promises");
      let src = await fs.readFile(a.path, "utf8");
      src = src
        .replace(/require\(filePath\)/g, "globalThis.__psData(filePath)")
        .replace(
          /require\(`\$\{DATA_DIR\}\/text\/\$\{name\}`\)/g,
          "globalThis.__psData(`${DATA_DIR}/text/${name}`)",
        )
        .replace(
          /require\(path\.resolve\(DATA_DIR, "aliases"\)\)/g,
          'globalThis.__psData(DATA_DIR + "/aliases")',
        )
        .replace(
          /require\(`\$\{__dirname\}\/\.\.\/config\/(custom-formats|formats)`\)/g,
          (_m, f) => `globalThis.__psData("/ps/sim/../config/${f}")`,
        )
        .replace(
          /require\(`\.\.\/data\/random-battles\/\$\{mod\}\/teams`\)/g,
          "globalThis.__psData(`/ps/data/random-battles/${mod}/teams`)",
        );
      return { contents: src, loader: "js", resolveDir: dirname(a.path) };
    });
  },
};

mkdirSync(dirname(OUT), { recursive: true });
const r = await build({
  entryPoints: ["psentry"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  outfile: OUT,
  minify: true,
  legalComments: "none",
  define: { __dirname: '"/ps/sim"', "process.env.NODE_ENV": '"production"' },
  plugins: [shims],
  logLevel: "warning",
  metafile: true,
});
const bytes = Object.values(r.metafile.outputs)[0].bytes;
console.log(
  `${relative(process.cwd(), OUT)} ${(bytes / 1024 / 1024).toFixed(2)} MB (${table.length} data files)`,
);
