// Node reference for e2e/sim.spec.ts: the same matchup as the browser runs, on the Node engine.
// `tsx e2e/sim-reference.ts <mine.txt> <theirs.txt>` → {"value": …}
import { readFileSync } from "node:fs";
import { gameSpec, loadPack } from "@ca/data";
import { FsPackSource } from "@ca/data/node";
import { parseShowdown } from "@ca/ingest";
import { analyzeMatchup, inProcessExecutor, simContext } from "@ca/sim";

const [mineFile, theirFile] = process.argv.slice(2);
const pack = loadPack(new FsPackSource(), "M-C");
const ctx = simContext(pack, gameSpec());
const legal = { legal: { species: pack.legal.species, items: pack.legal.items } };
const mine = parseShowdown(readFileSync(mineFile!, "utf8"), legal).members;
const theirs = parseShowdown(readFileSync(theirFile!, "utf8"), legal).members;
// the screen's "速い" budget (src/sim-worker.ts budgetOf("fast"))
const budget = {
  screenBattles: 1,
  topConfigs: 2,
  matrixBattles: 6,
  turnOptions: 2,
  turnRollouts: 1,
  fictitiousIterations: 1000,
};
const a = await analyzeMatchup(ctx, mine, theirs, inProcessExecutor(ctx, mine, theirs), budget, 1);
console.log(JSON.stringify({ value: a.equilibrium.value }));
