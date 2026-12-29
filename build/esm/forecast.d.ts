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
export declare const FORECAST_ROLE = "json.forecast";
/** Current version of the format */
export declare const FORECAST_VERSION = 1;
/** A forecast must not have more intervals than this. 14 days in steps of 15 minutes are 1344 */
export declare const FORECAST_MAX_POINTS = 1500;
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
export type ForecastErrorCode = 'invalid' | 'conflict' | 'notFound' | 'noForecast' | 'unsupportedVersion' | 'noPermission' | 'unit';
/** Error of the forecast functions. Check `code` and not the class: every adapter has its own copy of this module */
export declare class ForecastError extends Error {
    /** What went wrong */
    readonly code: ForecastErrorCode;
    /**
     * @param code What went wrong
     * @param message Description for the log
     */
    constructor(code: ForecastErrorCode, message: string);
}
/**
 * Checks a forecast and returns a copy that contains only the known attributes.
 *
 * @param forecast The forecast to check
 * @throws {ForecastError} with the code `invalid`
 */
export declare function checkForecast(forecast: Forecast): Forecast;
/**
 * Reads a forecast from the value of a state.
 *
 * @param value The value of the state
 * @throws {ForecastError} with the code `noForecast` or `unsupportedVersion`
 */
export declare function parseForecast(value: unknown): StoredForecast;
/**
 * Returns the part of a forecast that belongs to a window: all intervals that overlap with it, unchanged.
 *
 * @param forecast The forecast, e.g. from `parseForecast`
 * @param window The window. By default, it starts now and ends with the forecast
 * @param now The current time, to find out if the forecast is expired
 */
export declare function selectForecast(forecast: Forecast, window?: Partial<ForecastWindow>, now?: number): ForecastResult;
/** What `setForecast` did: stored it, had it already, or dropped it because a newer one is stored */
export type SetForecastResult = 'stored' | 'unchanged' | 'outdated';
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
export declare function setForecast(adapter: ioBroker.Adapter, id: string, forecast: Forecast, options?: {
    name?: ioBroker.StringOrTranslated;
}): Promise<SetForecastResult>;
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
export declare function getForecast(adapter: ioBroker.Adapter, id: string, options?: Partial<ForecastWindow> & {
    user?: ioBroker.ObjectIDs.User;
}): Promise<ForecastResult>;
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
export declare function getForecastEnergy(forecast: Forecast, window: ForecastWindow, options?: ForecastCalculationOptions): {
    value: number;
    unit: string;
} | null;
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
export declare function findForecastWindow(forecast: Forecast, options: Partial<ForecastWindow> & ForecastCalculationOptions & {
    duration: number;
    find: 'max' | 'min';
}): FoundForecastWindow | null;
