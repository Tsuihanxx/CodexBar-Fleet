// USD per million tokens: input, cached, output, long context, Fast, cache writes.
// Mirrors CostUsagePricing.swift. Keep the date cutovers here, not in the UI or wire data.
const rates = {
  "gpt-5": [1.25, 0.125, 10],
  "gpt-5-mini": [0.25, 0.025, 2],
  "gpt-5-nano": [0.05, 0.005, 0.4],
  "gpt-5-pro": [15, 15, 120],
  "gpt-5.2": [1.75, 0.175, 14],
  "gpt-5.2-pro": [21, 21, 168],
  "gpt-5.3-codex-spark": [0, 0, 0],
  "gpt-5.4": [2.5, 0.25, 15, true, 2],
  "gpt-5.4-mini": [0.75, 0.075, 4.5, false, 2],
  "gpt-5.4-nano": [0.2, 0.02, 1.25],
  "gpt-5.4-pro": [30, 30, 180, true],
  "gpt-5.5": [5, 0.5, 30, true, 2.5],
  "gpt-5.5-cyber": [12.5, 1.25, 75],
  "gpt-5.6-cyber": [12.5, 1.25, 75, false, null, 15.625],
  "gpt-5.6-sol": [4, 0.4, 20, true, 2, 5],
  "gpt-5.6-terra": [2, 0.2, 12, true, 2, 2.5],
  "gpt-5.6-luna": [0.2, 0.02, 1.2, true, 2, 0.25],
  "gpt-6-astra": [10, 1, 50, true, 2, 12.5],
  "gpt-6-sol": [2, 0.2, 10, true, null, 2.5],
  "gpt-6-luna": [0.1, 0.01, 0.5, true, 2, 0.125],
  "gpt-6.1-sol": [2, 0.1, 10, true, 2, 2.5],
  "gpt-6.1-terra": [1, 0.05, 5, true, 2, 1.25],
  "gpt-6.2-astra": [8, 0.4, 40, true, 2, 10],
};
const aliases = {
  "gpt-5-codex": "gpt-5",
  "gpt-5.1": "gpt-5",
  "gpt-5.1-codex": "gpt-5",
  "gpt-5.1-codex-max": "gpt-5",
  "gpt-5.1-codex-mini": "gpt-5-mini",
  "gpt-5.2-codex": "gpt-5.2",
  "gpt-5.3-codex": "gpt-5.2",
  "gpt-5.5-pro": "gpt-5.4-pro",
  "gpt-5.6": "gpt-5.6-sol",
  "gpt-reserve": "gpt-5.6-luna",
  "gpt-daybreak-blue-latest": "gpt-5.6-sol",
  "gpt-daybreak-red-latest": "gpt-5.6-cyber",
  "gpt-6.3-astra": "gpt-6.2-astra",
  "gpt-6.2-sol": "gpt-6.1-sol",
};

function price(row) {
  const model = row.model.replace(/^openai\//, "").replace(/-\d{4}-\d{2}-\d{2}$/, "");
  if (model === "codex-auto-review" && row.at >= 1791270000000 && !row.assumed) return 0;
  const key = Object.hasOwn(aliases, model) ? aliases[model] : model;
  if (!Object.hasOwn(rates, key)) return null;
  let rate = rates[key];
  if (key === "gpt-5.6-sol" && row.at < 1787270400000) rate = [5, 0.5, 30, true, 2, 6.25];
  if (key === "gpt-5.6-terra" && row.at < 1785369600000) rate = [2.5, 0.25, 15, true, 2, 3.125];
  if (key === "gpt-5.6-luna" && row.at < 1785369600000) rate = [1, 0.1, 6, true, 2, 1.25];
  const [input, cache, output, long, fast, write = input] = rate;
  const large = row.input > 272000;
  let factor = 1;
  if (row.tier === "priority") {
    if (!fast || (large && !model.startsWith("gpt-6"))) return null;
    factor = fast;
  } else if (row.tier === "ultrafast") {
    if (["gpt-6.2-astra", "gpt-6.2-sol"].includes(model)) factor = row.at < 1803888000000 ? 3 : 6;
    else if (["gpt-6-astra", "gpt-6.1-sol"].includes(model)) factor = 6;
    else return null;
  } else if (row.tier !== "default") return null;
  const prompt = (row.input - row.cached - row.write) * input + row.cached * cache + row.write * write;
  return ((prompt * (long && large ? 2 : 1) + row.output * output * (long && large ? 1.5 : 1)) * factor) / 1e6;
}
module.exports = { price };
