/**
 * USD → INR rate from a public FX API, kept in payment_method_settings.
 *
 * - Sources (in order): open.er-api.com, then frankfurter.dev. First one that answers with a sane number wins.
 * - Auto mode: the rate clients are converted at = market rate × (1 + margin%), refreshed every hour.
 * - Manual mode: the admin's own rate is used and the API is only fetched for display.
 * - A new market rate that jumps >10% from the previous one is rejected (bad data guard).
 * - In auto mode a rate older than STALE_MS is not used (INR deposits switch off) rather than risk a wrong conversion.
 */
const axios = require('axios');

const SOURCES = [
  { name: 'open.er-api.com', url: 'https://open.er-api.com/v6/latest/USD', pick: (d) => d?.result === 'success' && d?.rates?.INR },
  { name: 'frankfurter.dev', url: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR', pick: (d) => d?.rates?.INR },
];
const REFRESH_MS = 60 * 60 * 1000;
const STALE_MS = 48 * 60 * 60 * 1000;
const MAX_JUMP = 0.10;

const round4 = (n) => Math.round(n * 10000) / 10000;
const sane = (n) => Number.isFinite(n) && n >= 10 && n <= 1000;

async function fetchMarketRate() {
  const errors = [];
  for (const src of SOURCES) {
    try {
      const { data } = await axios.get(src.url, { timeout: 8000 });
      const rate = Number(src.pick(data));
      if (sane(rate)) return { rate, source: src.name };
      errors.push(`${src.name}: unexpected response`);
    } catch (err) {
      errors.push(`${src.name}: ${err.message}`);
    }
  }
  throw new Error(`Could not fetch the USD/INR rate (${errors.join('; ')})`);
}

async function getSettings() {
  const { PaymentMethodSetting } = require('../models');
  let s = await PaymentMethodSetting.findByPk(1);
  if (!s) s = await PaymentMethodSetting.create({ id: 1 });
  return s;
}

/** Rate clients are converted at: market + margin (auto) or the admin's rate (manual). */
const applyMargin = (market, marginPct) => round4(market * (1 + (Number(marginPct) || 0) / 100));

/** Recompute the effective rate from the stored market rate (e.g. after the margin or mode changed). */
async function recomputeEffective(settings) {
  if (settings.usdInrMode === 'auto' && Number(settings.usdInrMarketRate) > 0) {
    await settings.update({ usdInrRate: applyMargin(Number(settings.usdInrMarketRate), settings.usdInrMarginPct) });
  }
  return settings;
}

/** Fetch the market rate now and store it. Throws if no source works. */
async function refreshRate() {
  const settings = await getSettings();
  const { rate, source } = await fetchMarketRate();

  const previous = Number(settings.usdInrMarketRate) || 0;
  if (previous > 0 && Math.abs(rate - previous) / previous > MAX_JUMP) {
    throw new Error(`Rejected ${rate} from ${source}: more than ${MAX_JUMP * 100}% away from the previous rate ${previous}`);
  }

  const updates = { usdInrMarketRate: round4(rate), usdInrRateUpdatedAt: new Date(), usdInrRateSource: source };
  if (settings.usdInrMode === 'auto') updates.usdInrRate = applyMargin(rate, settings.usdInrMarginPct);
  await settings.update(updates);
  console.log(`[FX] USD/INR market ${rate} (${source})${settings.usdInrMode === 'auto' ? `, client rate ${updates.usdInrRate}` : ' (manual mode)'}`);
  return settings;
}

/** The rate to convert at right now; 0 means INR deposits are unavailable. */
async function getEffectiveRate() {
  const s = await getSettings();
  const rate = Number(s.usdInrRate) || 0;
  if (s.usdInrMode === 'auto') {
    const age = Date.now() - new Date(s.usdInrRateUpdatedAt || 0).getTime();
    if (!rate || !(age < STALE_MS)) return 0;
  }
  return rate;
}

/** What the admin page shows. */
function describe(s) {
  const updatedAt = s.usdInrRateUpdatedAt ? new Date(s.usdInrRateUpdatedAt).toISOString() : null;
  const age = updatedAt ? Date.now() - new Date(updatedAt).getTime() : null;
  return {
    mode: s.usdInrMode,
    rate: Number(s.usdInrRate) || 0,                 // what clients are converted at
    marketRate: Number(s.usdInrMarketRate) || 0,
    marginPct: Number(s.usdInrMarginPct) || 0,
    source: s.usdInrRateSource || null,
    updatedAt,
    stale: s.usdInrMode === 'auto' && (age === null || age >= STALE_MS),
    delayed: s.usdInrMode === 'auto' && age !== null && age >= 3 * REFRESH_MS, // fetches have been failing for 3+ hours
  };
}

let timer = null;
function start() {
  const tick = () => refreshRate().catch((err) => console.warn('[FX] refresh failed:', err.message));
  setTimeout(tick, 10 * 1000);
  timer = setInterval(tick, REFRESH_MS);
  timer.unref?.();
}

module.exports = { start, refreshRate, getEffectiveRate, recomputeEffective, describe };
