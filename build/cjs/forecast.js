"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var forecast_exports = {};
__export(forecast_exports, {
  FORECAST_MAX_POINTS: () => FORECAST_MAX_POINTS,
  FORECAST_ROLE: () => FORECAST_ROLE,
  FORECAST_VERSION: () => FORECAST_VERSION,
  ForecastError: () => ForecastError,
  checkForecast: () => checkForecast,
  findForecastWindow: () => findForecastWindow,
  getForecast: () => getForecast,
  getForecastEnergy: () => getForecastEnergy,
  parseForecast: () => parseForecast,
  selectForecast: () => selectForecast,
  setForecast: () => setForecast
});
module.exports = __toCommonJS(forecast_exports);
const FORECAST_ROLE = "json.forecast";
const FORECAST_VERSION = 1;
const FORECAST_MAX_POINTS = 1500;
const MAX_CLOCK_DIFFERENCE = 36e5;
const MIN_TIMESTAMP = 9466848e5;
const MAX_UNIT_LENGTH = 20;
const HOUR = 36e5;
const ENERGY_OF_POWER = { W: "Wh", kW: "kWh", MW: "MWh" };
const ENERGY_UNITS = Object.values(ENERGY_OF_POWER);
class ForecastError extends Error {
  static {
    __name(this, "ForecastError");
  }
  /** What went wrong */
  code;
  /**
   * @param code What went wrong
   * @param message Description for the log
   */
  constructor(code, message) {
    super(message);
    this.name = "ForecastError";
    this.code = code;
  }
}
function isTimestamp(value) {
  return Number.isSafeInteger(value) && value >= MIN_TIMESTAMP;
}
__name(isTimestamp, "isTimestamp");
function assertWindow(window) {
  if (!isTimestamp(window.start) || !isTimestamp(window.end) || window.end <= window.start) {
    throw new ForecastError("invalid", `Invalid window ${window.start} - ${window.end}: both must be UTC in ms, and the end after the start`);
  }
}
__name(assertWindow, "assertWindow");
function checkForecast(forecast) {
  const fail = /* @__PURE__ */ __name((message) => {
    throw new ForecastError("invalid", `Invalid forecast: ${message}`);
  }, "fail");
  if (!forecast || typeof forecast !== "object") {
    return fail("not an object");
  }
  const { issuedAt, expiresAt, unit, points } = forecast;
  if (!isTimestamp(issuedAt)) {
    return fail(`"issuedAt" must be a time stamp in ms, but it is ${String(issuedAt)}`);
  }
  if (!isTimestamp(expiresAt) || expiresAt <= issuedAt) {
    return fail(`"expiresAt" must be a time stamp in ms after "issuedAt", but it is ${String(expiresAt)}`);
  }
  if (typeof unit !== "string" || unit.length > MAX_UNIT_LENGTH) {
    return fail(`"unit" must be a text with up to ${MAX_UNIT_LENGTH} characters`);
  }
  if (!Array.isArray(points)) {
    return fail('"points" must be an array');
  }
  if (points.length > FORECAST_MAX_POINTS) {
    return fail(`${points.length} intervals, but only ${FORECAST_MAX_POINTS} are allowed`);
  }
  let lastEnd = 0;
  const checked = points.map((point, i) => {
    if (!point || !isTimestamp(point.start) || !isTimestamp(point.end) || point.end <= point.start) {
      return fail(`"start" and "end" of the interval ${i} must be time stamps in ms, the end after the start`);
    }
    if (typeof point.value !== "number" || !Number.isFinite(point.value)) {
      return fail(`the value of the interval ${i} is not a number. Leave an unknown interval out`);
    }
    if (point.start < lastEnd) {
      return fail(`the interval ${i} starts before the end of the previous one`);
    }
    lastEnd = point.end;
    return { start: point.start, end: point.end, value: point.value };
  });
  return { issuedAt, expiresAt, unit, points: checked };
}
__name(checkForecast, "checkForecast");
function parseForecast(value) {
  let stored;
  try {
    stored = typeof value === "string" ? JSON.parse(value) : void 0;
  } catch {
  }
  const version = stored?.version;
  if (!stored || typeof version !== "number") {
    throw new ForecastError("noForecast", "The state does not contain a forecast");
  }
  if (version > FORECAST_VERSION) {
    throw new ForecastError("unsupportedVersion", `The forecast has the format version ${version}, but only ${FORECAST_VERSION} is supported`);
  }
  try {
    return { version, ...checkForecast(stored) };
  } catch (e) {
    throw new ForecastError("noForecast", `The state does not contain a valid forecast. ${e.message}`);
  }
}
__name(parseForecast, "parseForecast");
function selectForecast(forecast, window = {}, now = Date.now()) {
  const start = window.start ?? now;
  const lastEnd = forecast.points[forecast.points.length - 1]?.end ?? 0;
  const end = window.end ?? Math.max(lastEnd, start + 1);
  assertWindow({ start, end });
  const points = forecast.points.filter((point) => point.end > start && point.start < end);
  let status = "empty";
  if (points.length) {
    const complete = points[0].start <= start && points[points.length - 1].end >= end && points.every((point, i) => !i || point.start === points[i - 1].end);
    status = complete ? "ok" : "incomplete";
  }
  return {
    start,
    end,
    status,
    expired: forecast.expiresAt <= now,
    issuedAt: forecast.issuedAt,
    expiresAt: forecast.expiresAt,
    unit: forecast.unit,
    points
  };
}
__name(selectForecast, "selectForecast");
const writes = /* @__PURE__ */ new WeakMap();
async function writeForecast(adapter, id, forecast, name) {
  const value = JSON.stringify({ version: FORECAST_VERSION, ...forecast });
  const state = await adapter.getStateAsync(id);
  if (state?.val) {
    let stored;
    try {
      stored = parseForecast(state.val);
    } catch {
    }
    if (stored && stored.issuedAt <= Date.now() + MAX_CLOCK_DIFFERENCE) {
      if (stored.issuedAt > forecast.issuedAt) {
        return "outdated";
      }
      if (stored.issuedAt === forecast.issuedAt) {
        if (JSON.stringify({ ...stored, version: FORECAST_VERSION }) === value) {
          return "unchanged";
        }
        throw new ForecastError("conflict", `Another forecast from ${new Date(forecast.issuedAt).toISOString()} is already stored in "${id}"`);
      }
    }
  }
  await adapter.setObjectNotExistsAsync(id, {
    type: "state",
    common: { name, type: "string", role: FORECAST_ROLE, read: true, write: false },
    native: {}
  });
  await adapter.setStateAsync(id, value, true);
  return "stored";
}
__name(writeForecast, "writeForecast");
async function setForecast(adapter, id, forecast, options = {}) {
  if (!id || typeof id !== "string") {
    throw new ForecastError("invalid", "No ID of the state");
  }
  const checked = checkForecast(forecast);
  if (checked.issuedAt > Date.now() + MAX_CLOCK_DIFFERENCE) {
    throw new ForecastError("invalid", `Invalid forecast: "issuedAt" is in the future (${new Date(checked.issuedAt).toISOString()})`);
  }
  const ownId = id.startsWith(`${adapter.namespace}.`) ? id.substring(adapter.namespace.length + 1) : id;
  let running = writes.get(adapter);
  if (!running) {
    running = /* @__PURE__ */ new Map();
    writes.set(adapter, running);
  }
  const write = (running.get(ownId) ?? Promise.resolve()).catch(() => {
  }).then(() => writeForecast(adapter, ownId, checked, options.name ?? ownId));
  running.set(ownId, write);
  try {
    return await write;
  } finally {
    if (running.get(ownId) === write) {
      running.delete(ownId);
    }
  }
}
__name(setForecast, "setForecast");
async function getForecast(adapter, id, options = {}) {
  let state;
  try {
    state = await adapter.getForeignStateAsync(id, options.user ? { user: options.user } : void 0);
  } catch (e) {
    if (String(e?.message ?? e).includes("permissionError")) {
      throw new ForecastError("noPermission", `No permission to read "${id}"`);
    }
    throw e;
  }
  if (state?.val === void 0 || state.val === null) {
    throw new ForecastError("notFound", `There is no forecast in "${id}"`);
  }
  return selectForecast(parseForecast(state.val), { start: options.start, end: options.end });
}
__name(getForecast, "getForecast");
function integrate(points, isAmount, start, end) {
  let sum = 0;
  let coveredTo = start;
  for (const point of points) {
    if (point.end <= start) {
      continue;
    }
    if (point.start >= end) {
      break;
    }
    if (point.start > coveredTo) {
      return null;
    }
    const duration = Math.min(point.end, end) - Math.max(point.start, start);
    sum += isAmount ? point.value * duration / (point.end - point.start) : point.value * duration;
    coveredTo = point.end;
  }
  return coveredTo >= end ? sum : null;
}
__name(integrate, "integrate");
function getForecastEnergy(forecast, window, options = {}) {
  assertWindow(window);
  const isAmount = ENERGY_UNITS.includes(forecast.unit);
  const unit = isAmount ? forecast.unit : ENERGY_OF_POWER[forecast.unit];
  if (!unit) {
    throw new ForecastError("unit", `Cannot calculate an energy from values in "${forecast.unit}"`);
  }
  if (!options.allowExpired && forecast.expiresAt <= Date.now()) {
    return null;
  }
  const sum = integrate(forecast.points, isAmount, window.start, window.end);
  return sum === null ? null : { value: isAmount ? sum : sum / HOUR, unit };
}
__name(getForecastEnergy, "getForecastEnergy");
function findForecastWindow(forecast, options) {
  const { duration, find } = options;
  if (!Number.isSafeInteger(duration) || duration <= 0) {
    throw new ForecastError("invalid", `The duration must be a positive number of ms, but it is ${duration}`);
  }
  if (find !== "max" && find !== "min") {
    throw new ForecastError("invalid", `"find" must be "max" or "min", but it is ${String(find)}`);
  }
  const now = Date.now();
  const { points } = forecast;
  const from = options.start ?? now;
  const to = options.end ?? points[points.length - 1]?.end ?? 0;
  if (!options.allowExpired && forecast.expiresAt <= now || from + duration > to) {
    return null;
  }
  const isAmount = ENERGY_UNITS.includes(forecast.unit);
  const starts = /* @__PURE__ */ new Set([from, to - duration]);
  for (const point of points) {
    starts.add(point.start);
    starts.add(point.end - duration);
  }
  let best = null;
  for (const start of [...starts].sort((a, b) => a - b)) {
    if (start < from || start + duration > to) {
      continue;
    }
    const sum = integrate(points, isAmount, start, start + duration);
    if (sum === null) {
      continue;
    }
    const value = isAmount ? sum : sum / duration;
    const tolerance = best ? Math.abs(best.value) * 1e-9 : 0;
    if (!best || (find === "max" ? value > best.value + tolerance : value < best.value - tolerance)) {
      best = { start, end: start + duration, value };
    }
  }
  return best;
}
__name(findForecastWindow, "findForecastWindow");
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  FORECAST_MAX_POINTS,
  FORECAST_ROLE,
  FORECAST_VERSION,
  ForecastError,
  checkForecast,
  findForecastWindow,
  getForecast,
  getForecastEnergy,
  parseForecast,
  selectForecast,
  setForecast
});
//# sourceMappingURL=forecast.js.map
