/**
 * USD → INR rate from xchangeapi.com, kept in payment_method_settings and pushed to every open page.
 *
 * - Primary source: https://api.xchangeapi.com/latest?base=USD with the key in XCHANGE_API_KEY (sent as the `api-key` header).
 *   Fallbacks (open.er-api.com, frankfurter.dev) are used only while the primary fails, and say so in the log and the admin panel.
 * - Real time: refreshed every FX_REFRESH_SECONDS (default 60). Each change is emitted over Socket.IO
 *   ("fx:rate" to everyone, "fx:rateInfo" with margin and market rate to admins), so open pages update without a reload.
 * - Auto mode: the rate clients are converted at = market rate × (1 + margin%).
 * - Manual mode: the admin's own rate is used and the API is only fetched for display.
 * - A new market rate that jumps >10% from the previous one is rejected (bad data guard).
 * - In auto mode a rate older than FX_STALE_MINUTES (default 60) is not used (INR deposits switch off) rather than risk a wrong conversion.
 */
const axios = require('axios');

const REFRESH_MS = Math.max(10, Number(process.env.FX_REFRESH_SECONDS) || 60) * 1000;
const STALE_MS = Math.max(5, Number(process.env.FX_STALE_MINUTES) || 60) * 60 * 1000;
const RATE_LIMIT_BACKOFF_MS = 5 * 60 * 1000;
const MAX_JUMP = 0.10;

// Different providers nest the rates differently; accept the common shapes.
const pickInr = (d) => d?.rates?.INR ?? d?.data?.rates?.INR ?? d?.conversion_rates?.INR ?? d?.result?.rates?.INR;

const FALLBACK_SOURCES = [
  { name: 'open.er-api.com', url: 'https://open.er-api.com/v6/latest/USD', pick: (d) => d?.result === 'success' && d?.rates?.INR },
  { name: 'frankfurter.dev', url: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR', pick: (d) => d?.rates?.INR },
];

let backoffUntil = 0;       // set after a 429 from the primary source
let warnedNoKey = false;
let lastPublishedRate = null;

function sources() {
  const key = (process.env.XCHANGE_API_KEY || '').trim();
  if (!key && !warnedNoKey) {
    warnedNoKey = true;
    console.warn('[FX] XCHANGE_API_KEY is not set: using the free fallback sources. Add the key to .env for the xchangeapi.com feed.');
  }
  const primary = key && Date.now() >= backoffUntil
    ? [{ name: 'xchangeapi.com', url: 'https://api.xchangeapi.com/latest?base=USD', headers: { 'api-key': key }, pick: pickInr, primary: true }]
    : [];
  return [...primary, ...FALLBACK_SOURCES];
}

const round4 = (n) => Math.round(n * 10000) / 10000;
const sane = (n) => Number.isFinite(n) && n >= 10 && n <= 1000;

async function fetchMarketRate() {
  const errors = [];
  for (const src of sources()) {
    try {
      const { data } = await axios.get(src.url, { timeout: 8000, headers: src.headers });
      const rate = Number(src.pick(data));
      if (sane(rate)) {
        if (!src.primary && errors.length && (process.env.XCHANGE_API_KEY || '').trim()) console.warn(`[FX] xchangeapi.com unavailable, using ${src.name}: ${errors.join('; ')}`);
        return { rate, source: src.name };
      }
      const keys = data && typeof data === 'object' ? Object.keys(data).join(',') : typeof data;
      errors.push(`${src.name}: unexpected response (${keys})`);
    } catch (err) {
      if (src.primary && err.response?.status === 429) {
        backoffUntil = Date.now() + RATE_LIMIT_BACKOFF_MS;
        errors.push(`${src.name}: rate limit reached, pausing it for 5 minutes`);
      } else {
        errors.push(`${src.name}: ${err.response?.status ? `HTTP ${err.response.status}` : err.message}`);
      }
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
let inflight = null;
async function refreshRate() {
  if (!inflight) inflight = doRefresh().finally(() => { inflight = null; });
  return inflight;
}

async function doRefresh() {
  const settings = await getSettings();
  const { rate, source } = await fetchMarketRate();

  const previous = Number(settings.usdInrMarketRate) || 0;
  if (previous > 0 && Math.abs(rate - previous) / previous > MAX_JUMP) {
    throw new Error(`Rejected ${rate} from ${source}: more than ${MAX_JUMP * 100}% away from the previous rate ${previous}`);
  }

  const updates = { usdInrMarketRate: round4(rate), usdInrRateUpdatedAt: new Date(), usdInrRateSource: source };
  if (settings.usdInrMode === 'auto') updates.usdInrRate = applyMargin(rate, settings.usdInrMarginPct);
  await settings.update(updates);
  if (round4(rate) !== previous) {
    console.log(`[FX] USD/INR market ${rate} (${source})${settings.usdInrMode === 'auto' ? `, client rate ${updates.usdInrRate}` : ' (manual mode)'}`);
  }
  publish(settings);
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
    delayed: s.usdInrMode === 'auto' && age !== null && age >= Math.max(5 * REFRESH_MS, 5 * 60 * 1000), // several refreshes in a row have failed
  };
}

/** Push the current rate to every open page. Clients only get the rate they are converted at; admins also get margin and market rate. */
function publish(settings, { force = false } = {}) {
  try {
    const { getIo } = require('../config/socket');
    const io = getIo();
    const info = describe(settings);
    const effective = info.mode === 'auto' && info.stale ? 0 : info.rate;
    if (force || effective !== lastPublishedRate) {
      lastPublishedRate = effective;
      io.emit('fx:rate', { usdInrRate: effective, updatedAt: info.updatedAt });
    }
    io.to('admin_room').emit('fx:rateInfo', info);
  } catch { /* socket server not started yet */ }
}

let timer = null;
function start() {
  const tick = async () => {
    try {
      await refreshRate();
    } catch (err) {
      console.warn('[FX] refresh failed:', err.message);
      try { publish(await getSettings()); } catch { /* ignore */ }  // tells open pages if the rate has gone stale
    }
    timer = setTimeout(tick, REFRESH_MS);  // next run only after this one finished: no overlapping requests
    timer.unref?.();
  };
  timer = setTimeout(tick, 3 * 1000);
  timer.unref?.();
}

module.exports = { start, refreshRate, getEffectiveRate, recomputeEffective, describe, publish, _fetchMarketRate: fetchMarketRate };
