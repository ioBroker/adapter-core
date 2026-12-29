import type {} from '@iobroker/types';

/**
 * Forecasts: values of the future, e.g. the expected PV power or the energy prices of tomorrow.
 *
 * A forecast is a normal state of the providing adapter with `common.type: "string"` and
 * `common.role: "json.forecast"`. Its value is the JSON of a `StoredForecast`. So rights, backup, subscriptions
 * and the access from web pages are the ones of every state, and a forecast can be read while its provider does not
 * run. The state with the current measured value is another one, a new forecast never touches it.
 *
 * - A value applies from `start` (inclusive) to `end` (exclusive), both in UTC milliseconds.
 * - A gap stays a gap, it is never filled with 0.
 * - The value of a power (W, kW), a price or a temperature is the mean of its interval. The value of an energy
 *   (Wh, kWh) is the amount of its interval. Power and energy are different forecasts.
 *
 * This module is intentionally free of Node.js imports, so it can also be consumed by browser builds.
 */

/** Role of a state that contains a forecast */
export const FORECAST_ROLE = 'json.forecast';

/** Current version of the format */
export const FORECAST_VERSION = 1;

/** A forecast must not have more intervals than this. 14 days in steps of 15 minutes are 1344 */
export const FORECAST_MAX_POINTS = 1500;

/** So much may the clock of the source be ahead. Without a limit one wrong `issuedAt` blocks all later forecasts */
const MAX_CLOCK_DIFFERENCE = 3_600_000;

/** 2000-01-01. A smaller time stamp is most likely in seconds */
const MIN_TIMESTAMP = 946_684_800_000;

const MAX_UNIT_LENGTH = 20;

const HOUR = 3_600_000;

/** Unit of the energy for every unit of power */
const ENERGY_OF_POWER: Record<string, string> = { W: 'Wh', kW: 'kWh', MW: 'MWh' };

const ENERGY_UNITS = Object.values(ENERGY_OF_POWER);

/** One interval of a forecast */
export interface ForecastPoint {
    /** Start of the interval (inclusive), UTC in ms */
    start: number;
    /** End of the interval (exclusive), UTC in ms */
    end: number;
    /** The value of this interval */
    value: number;
}

/** A forecast as the adapter delivers it */
export interface Forecast {
    /** When the source made this forecast, UTC in ms. A newer one replaces an older one */
    issuedAt: number;
    /** From this time on the forecast must not be used anymore, UTC in ms */
    expiresAt: number;
    /** Unit of the values, e.g. `W` */
    unit: string;
    /** The intervals, oldest first and without overlaps. Gaps are allowed */
    points: ForecastPoint[];
}

/** A forecast as it is stored in the state */
export interface StoredForecast extends Forecast {
    /** Version of the format */
    version: number;
}

/** A period of time */
export interface ForecastWindow {
    /** Start (inclusive), UTC in ms */
    start: number;
    /** End (exclusive), UTC in ms */
    end: number;
}

/**
 * How far a window is covered:
 * - `ok` - completely
 * - `incomplete` - there is a gap in the window, or the forecast begins later or ends earlier
 * - `empty` - not at all
 */
export type ForecastStatus = 'ok' | 'incomplete' | 'empty';

/** The part of a forecast that belongs to a window */
export interface ForecastResult extends Forecast, ForecastWindow {
    /** How far the window is covered */
    status: ForecastStatus;
    /** `expiresAt` is over. The values are still here, but nothing should be switched by them */
    expired: boolean;
}

/**
 * What went wrong:
 * - `invalid` - the forecast, the state ID or the window is not valid
 * - `conflict` - another forecast with the same `issuedAt` is already stored
 * - `notFound` - there is no such state, or it has no value yet
 * - `noForecast` - the state does not contain a forecast
 * - `unsupportedVersion` - the forecast was written in a newer format
 * - `noPermission` - the user may not read the state
 * - `unit` - the calculation is not possible with this unit
 */
export type ForecastErrorCode =
    'invalid' | 'conflict' | 'notFound' | 'noForecast' | 'unsupportedVersion' | 'noPermission' | 'unit';

/** Error of the forecast functions. Check `code` and not the class: every adapter has its own copy of this module */
export class ForecastError extends Error {
    /** What went wrong */
    readonly code: ForecastErrorCode;

    /**
     * @param code What went wrong
     * @param message Description for the log
     */
    constructor(code: ForecastErrorCode, message: string) {
        super(message);
        this.name = 'ForecastError';
        this.code = code;
    }
}

function isTimestamp(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= MIN_TIMESTAMP;
}

function assertWindow(window: ForecastWindow): void {
    if (!isTimestamp(window.start) || !isTimestamp(window.end) || window.end <= window.start) {
        throw new ForecastError(
            'invalid',
            `Invalid window ${window.start} - ${window.end}: both must be UTC in ms, and the end after the start`,
        );
    }
}

/**
 * Checks a forecast and returns a copy that contains only the known attributes.
 *
 * @param forecast The forecast to check
 * @throws {ForecastError} with the code `invalid`
 */
export function checkForecast(forecast: Forecast): Forecast {
    const fail = (message: string): never => {
        throw new ForecastError('invalid', `Invalid forecast: ${message}`);
    };

    if (!forecast || typeof forecast !== 'object') {
        return fail('not an object');
    }
    const { issuedAt, expiresAt, unit, points } = forecast;

    if (!isTimestamp(issuedAt)) {
        return fail(`"issuedAt" must be a time stamp in ms, but it is ${String(issuedAt)}`);
    }
    if (!isTimestamp(expiresAt) || expiresAt <= issuedAt) {
        return fail(`"expiresAt" must be a time stamp in ms after "issuedAt", but it is ${String(expiresAt)}`);
    }
    if (typeof unit !== 'string' || unit.length > MAX_UNIT_LENGTH) {
        return fail(`"unit" must be a text with up to ${MAX_UNIT_LENGTH} characters`);
    }
    if (!Array.isArray(points)) {
        return fail('"points" must be an array');
    }
    if (points.length > FORECAST_MAX_POINTS) {
        return fail(`${points.length} intervals, but only ${FORECAST_MAX_POINTS} are allowed`);
    }

    let lastEnd = 0;
    const checked = points.map((point, i): ForecastPoint => {
        if (!point || !isTimestamp(point.start) || !isTimestamp(point.end) || point.end <= point.start) {
            return fail(`"start" and "end" of the interval ${i} must be time stamps in ms, the end after the start`);
        }
        if (typeof point.value !== 'number' || !Number.isFinite(point.value)) {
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

/**
 * Reads a forecast from the value of a state.
 *
 * @param value The value of the state
 * @throws {ForecastError} with the code `noForecast` or `unsupportedVersion`
 */
export function parseForecast(value: unknown): StoredForecast {
    let stored: StoredForecast | undefined;
    try {
        stored = typeof value === 'string' ? JSON.parse(value) : undefined;
    } catch {
        // handled below
    }
    const version = stored?.version;
    if (!stored || typeof version !== 'number') {
        throw new ForecastError('noForecast', 'The state does not contain a forecast');
    }
    if (version > FORECAST_VERSION) {
        throw new ForecastError(
            'unsupportedVersion',
            `The forecast has the format version ${version}, but only ${FORECAST_VERSION} is supported`,
        );
    }
    try {
        return { version, ...checkForecast(stored) };
    } catch (e) {
        throw new ForecastError('noForecast', `The state does not contain a valid forecast. ${(e as Error).message}`);
    }
}

/**
 * Returns the part of a forecast that belongs to a window: all intervals that overlap with it, unchanged.
 *
 * @param forecast The forecast, e.g. from `parseForecast`
 * @param window The window. By default, it starts now and ends with the forecast
 * @param now The current time, to find out if the forecast is expired
 */
export function selectForecast(
    forecast: Forecast,
    window: Partial<ForecastWindow> = {},
    now: number = Date.now(),
): ForecastResult {
    const start = window.start ?? now;
    const lastEnd = forecast.points[forecast.points.length - 1]?.end ?? 0;
    // without an end, a forecast that is already over gives an empty window and not an error
    const end = window.end ?? Math.max(lastEnd, start + 1);
    assertWindow({ start, end });

    const points = forecast.points.filter(point => point.end > start && point.start < end);

    let status: ForecastStatus = 'empty';
    if (points.length) {
        const complete =
            points[0].start <= start &&
            points[points.length - 1].end >= end &&
            points.every((point, i) => !i || point.start === points[i - 1].end);
        status = complete ? 'ok' : 'incomplete';
    }

    return {
        start,
        end,
        status,
        expired: forecast.expiresAt <= now,
        issuedAt: forecast.issuedAt,
        expiresAt: forecast.expiresAt,
        unit: forecast.unit,
        points,
    };
}

/** What `setForecast` did: stored it, had it already, or dropped it because a newer one is stored */
export type SetForecastResult = 'stored' | 'unchanged' | 'outdated';

/** The last write of every forecast of every adapter instance, so parallel calls are executed one after another */
const writes = new WeakMap<object, Map<string, Promise<unknown>>>();

async function writeForecast(
    adapter: ioBroker.Adapter,
    id: string,
    forecast: Forecast,
    name: ioBroker.StringOrTranslated,
): Promise<SetForecastResult> {
    const value = JSON.stringify({ version: FORECAST_VERSION, ...forecast });

    const state = await adapter.getStateAsync(id);
    if (state?.val) {
        let stored: StoredForecast | undefined;
        try {
            stored = parseForecast(state.val);
        } catch {
            // it is of no use for anybody, so replace it
        }
        if (stored && stored.issuedAt <= Date.now() + MAX_CLOCK_DIFFERENCE) {
            if (stored.issuedAt > forecast.issuedAt) {
                return 'outdated';
            }
            if (stored.issuedAt === forecast.issuedAt) {
                if (JSON.stringify({ ...stored, version: FORECAST_VERSION }) === value) {
                    return 'unchanged';
                }
                throw new ForecastError(
                    'conflict',
                    `Another forecast from ${new Date(forecast.issuedAt).toISOString()} is already stored in "${id}"`,
                );
            }
        }
    }

    await adapter.setObjectNotExistsAsync(id, {
        type: 'state',
        common: { name, type: 'string', role: FORECAST_ROLE, read: true, write: false },
        native: {},
    });
    await adapter.setStateAsync(id, value, true);
    return 'stored';
}

/**
 * Stores a forecast in a state of this adapter and replaces the previous one completely. The state is created if it
 * does not exist.
 *
 * A forecast that is older than the stored one is dropped. If anything is wrong, the stored forecast is kept.
 *
 * @param adapter The adapter instance
 * @param id The ID of the state, relative to the instance, e.g. `plants.roof.forecast.power`
 * @param forecast The forecast
 * @param options Further options
 * @param options.name Name of the state if it must be created, by default the ID
 * @throws {ForecastError} with the code `invalid` or `conflict`
 */
export async function setForecast(
    adapter: ioBroker.Adapter,
    id: string,
    forecast: Forecast,
    options: { name?: ioBroker.StringOrTranslated } = {},
): Promise<SetForecastResult> {
    if (!id || typeof id !== 'string') {
        throw new ForecastError('invalid', 'No ID of the state');
    }
    const checked = checkForecast(forecast);
    if (checked.issuedAt > Date.now() + MAX_CLOCK_DIFFERENCE) {
        throw new ForecastError(
            'invalid',
            `Invalid forecast: "issuedAt" is in the future (${new Date(checked.issuedAt).toISOString()})`,
        );
    }
    const ownId = id.startsWith(`${adapter.namespace}.`) ? id.substring(adapter.namespace.length + 1) : id;

    let running = writes.get(adapter);
    if (!running) {
        running = new Map();
        writes.set(adapter, running);
    }
    const write = (running.get(ownId) ?? Promise.resolve())
        // the error of the previous call belongs to its caller
        .catch(() => {})
        .then(() => writeForecast(adapter, ownId, checked, options.name ?? ownId));
    running.set(ownId, write);
    try {
        return await write;
    } finally {
        if (running.get(ownId) === write) {
            running.delete(ownId);
        }
    }
}

/**
 * Reads a forecast of any adapter.
 *
 * @param adapter The adapter instance
 * @param id The full ID of the state with the forecast, e.g. `pvforecast.0.plants.roof.forecast.power`
 * @param options Window and user
 * @param options.start Start of the window (inclusive), UTC in ms. By default, now
 * @param options.end End of the window (exclusive), UTC in ms. By default, the end of the forecast
 * @param options.user Read with the rights of this user, e.g. `system.user.guest`
 * @throws {ForecastError} with the code `notFound`, `noForecast`, `unsupportedVersion`, `noPermission` or `invalid`
 */
export async function getForecast(
    adapter: ioBroker.Adapter,
    id: string,
    options: Partial<ForecastWindow> & { user?: ioBroker.ObjectIDs.User } = {},
): Promise<ForecastResult> {
    let state: ioBroker.State | null | undefined;
    try {
        state = await adapter.getForeignStateAsync(id, options.user ? { user: options.user } : undefined);
    } catch (e) {
        // js-controller rejects with this text, there is no error code
        if (String((e as Error)?.message ?? e).includes('permissionError')) {
            throw new ForecastError('noPermission', `No permission to read "${id}"`);
        }
        throw e;
    }
    if (state?.val === undefined || state.val === null) {
        throw new ForecastError('notFound', `There is no forecast in "${id}"`);
    }
    return selectForecast(parseForecast(state.val), { start: options.start, end: options.end });
}

/**
 * Sum of `value * duration` in a window, or for an energy the sum of the amounts. An interval that is only partly in
 * the window counts with this part.
 *
 * @param points The intervals, oldest first
 * @param isAmount The values are amounts, e.g. an energy
 * @param start Start of the window
 * @param end End of the window
 * @returns `null` if the window is not completely covered
 */
function integrate(points: ForecastPoint[], isAmount: boolean, start: number, end: number): number | null {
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
        sum += isAmount ? (point.value * duration) / (point.end - point.start) : point.value * duration;
        coveredTo = point.end;
    }
    return coveredTo >= end ? sum : null;
}

/** Options of the calculations */
export interface ForecastCalculationOptions {
    /** Also calculate with an expired forecast */
    allowExpired?: boolean;
}

/**
 * Calculates the energy in a window from a forecast of power (W, kW, MW) or energy (Wh, kWh, MWh).
 *
 * @param forecast The forecast, e.g. from `getForecast`
 * @param window The window
 * @param options Further options
 * @returns The energy in Wh, kWh or MWh - according to the unit of the forecast. `null` if the forecast is expired or
 * does not cover the whole window
 * @throws {ForecastError} with the code `unit` or `invalid`
 */
export function getForecastEnergy(
    forecast: Forecast,
    window: ForecastWindow,
    options: ForecastCalculationOptions = {},
): { value: number; unit: string } | null {
    assertWindow(window);
    const isAmount = ENERGY_UNITS.includes(forecast.unit);
    const unit = isAmount ? forecast.unit : ENERGY_OF_POWER[forecast.unit];
    if (!unit) {
        throw new ForecastError('unit', `Cannot calculate an energy from values in "${forecast.unit}"`);
    }
    if (!options.allowExpired && forecast.expiresAt <= Date.now()) {
        return null;
    }
    const sum = integrate(forecast.points, isAmount, window.start, window.end);
    return sum === null ? null : { value: isAmount ? sum : sum / HOUR, unit };
}

/** The result of `findForecastWindow` */
export interface FoundForecastWindow extends ForecastWindow {
    /** Mean of the values in the window. For a forecast of an energy, the energy in the window */
    value: number;
}

/**
 * Finds the best continuous window, e.g. the two hours with the most PV power or with the lowest price. Only windows
 * that are completely covered count. Of equal windows the earliest one wins.
 *
 * @param forecast The forecast, e.g. from `getForecast`
 * @param options What to search for
 * @param options.duration Length of the window in ms
 * @param options.find `max` for the highest values, `min` for the lowest
 * @param options.start The window must not start earlier, UTC in ms. By default, now
 * @param options.end The window must not end later, UTC in ms. By default, the end of the forecast
 * @returns The window, or `null` if the forecast is expired or no window is completely covered
 * @throws {ForecastError} with the code `invalid`
 */
export function findForecastWindow(
    forecast: Forecast,
    options: Partial<ForecastWindow> & ForecastCalculationOptions & { duration: number; find: 'max' | 'min' },
): FoundForecastWindow | null {
    const { duration, find } = options;
    if (!Number.isSafeInteger(duration) || duration <= 0) {
        throw new ForecastError('invalid', `The duration must be a positive number of ms, but it is ${duration}`);
    }
    if (find !== 'max' && find !== 'min') {
        throw new ForecastError('invalid', `"find" must be "max" or "min", but it is ${String(find)}`);
    }
    const now = Date.now();
    const { points } = forecast;
    const from = options.start ?? now;
    const to = options.end ?? points[points.length - 1]?.end ?? 0;

    if ((!options.allowExpired && forecast.expiresAt <= now) || from + duration > to) {
        return null;
    }

    const isAmount = ENERGY_UNITS.includes(forecast.unit);

    // The values are constant within an interval, so the best window begins or ends at the border of an interval, or
    // it is the first or the last possible one
    const starts = new Set([from, to - duration]);
    for (const point of points) {
        starts.add(point.start);
        starts.add(point.end - duration);
    }

    let best: FoundForecastWindow | null = null;
    for (const start of [...starts].sort((a, b) => a - b)) {
        if (start < from || start + duration > to) {
            continue;
        }
        const sum = integrate(points, isAmount, start, start + duration);
        if (sum === null) {
            continue;
        }
        const value = isAmount ? sum : sum / duration;
        // rounding errors must not let a later window win
        const tolerance = best ? Math.abs(best.value) * 1e-9 : 0;
        if (!best || (find === 'max' ? value > best.value + tolerance : value < best.value - tolerance)) {
            best = { start, end: start + duration, value };
        }
    }
    return best;
}
