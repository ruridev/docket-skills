// Dollars per million tokens, per model. server/prices.json ships with the app; data/prices.json
// (edited in Settings) overrides it model by model. A model with no price shows tokens only.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './paths.js';
import { readJson, writeJson } from './store.js';

const FIELDS = ['in', 'out', 'cw5', 'cw1', 'cr'];

export function loadPrices(dataDir) {
  const shipped = readJson(path.join(ROOT, 'server', 'prices.json'), { asOf: null, models: {} });
  const own = readJson(path.join(dataDir, 'prices.json'), { models: {} });
  return { asOf: shipped.asOf, models: { ...shipped.models, ...own.models }, own: own.models || {} };
}

/** Checks a price table sent by the UI: { model: { in, out, cw5, cw1, cr } } with numbers ≥ 0. */
export function validatePrices(input) {
  const out = {};
  for (const [model, p] of Object.entries(input && typeof input === 'object' ? input : {})) {
    if (!/^[\w.:@/-]{1,100}$/.test(model) || !p || typeof p !== 'object') return { error: 'model' };
    const row = {};
    for (const f of FIELDS) {
      const v = Number(p[f]);
      if (!Number.isFinite(v) || v < 0 || v > 10000) return { error: 'price' };
      row[f] = v;
    }
    out[model] = row;
  }
  return { value: out };
}

export function savePrices(dataDir, models) {
  writeJson(path.join(dataDir, 'prices.json'), { models });
}

/** The price row for a model id: an exact match, else the longest listed id it starts with. */
export function priceOf(prices, model) {
  if (prices.models[model]) return prices.models[model];
  const key = Object.keys(prices.models).filter((k) => model.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  return key ? prices.models[key] : null;
}

/** Dollars for token counts { in, out, cw5, cw1, cr }, or null when the model has no price. */
export function dollars(prices, model, tok) {
  const p = priceOf(prices, model);
  if (!p) return null;
  return FIELDS.reduce((sum, f) => sum + (tok[f] || 0) * (p[f] || 0), 0) / 1e6;
}

export const hasFile = (dataDir) => fs.existsSync(path.join(dataDir, 'prices.json'));
