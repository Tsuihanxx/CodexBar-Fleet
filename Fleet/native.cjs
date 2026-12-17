// The native client owns the quota reader, preferences and menu. This child only
// reads usage records and synchronizes the same ledger as the Windows client.
const fs = require("node:fs");
const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { createInterface } = require("node:readline");

const [dir, selected, period] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8"));
const worker = new Worker(path.join(__dirname, "worker.cjs"), {
  workerData: { dir, config, device: selected, days: Number(period), nativeMenu: true },
});
const input = createInterface({ input: process.stdin });
input.on("line", (line) => worker.postMessage(JSON.parse(line)));
input.on("close", () => process.exit(0));
process.stdout.on("error", () => process.exit(1));
worker.on("message", (data) => {
  const { history: _history, quota: _quota, ...report } = data;
  process.stdout.write(JSON.stringify(report) + "\n");
});
