import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { controllerToolsInternal, resolveNamedModule } from './controllerTools.js';
import { type ExitCodes } from './exitCodes.js';
import * as utils from './utils.js';
import '@iobroker/types';
import type { IoBJson } from '@iobroker/types/build/config';

// Export utility methods to be used in adapters
export { commonTools } from './controllerTools.js';
export * from './utils.js';
export * as I18n from './i18n.js';
export * as TokenRefresher from './TokenRefresher.js';
export * as Credentials from './credentials.js';
export * as Forecast from './forecast.js';

/**
 * Returns the absolute path of the data directory for the current host. On linux, this is usually `/opt/iobroker/iobroker-data`.
 */
export function getAbsoluteDefaultDataDir(): string {
    return join(utils.controllerDir, controllerToolsInternal.getDefaultDataDir());
}

/**
 * Reads the configuration file of JS-Controller (`iobroker.json`). On linux, this is usually `/opt/iobroker/iobroker-data/iobroker.json`.
 */
export function getConfig(): IoBJson {
    // JS-Controller knows where its config lives (data directory, IOBROKER_DATA_DIR or `conf/` in dev installations)
    const configFile =
        typeof controllerToolsInternal.getConfigFileName === 'function'
            ? controllerToolsInternal.getConfigFileName()
            : join(utils.controllerDir, 'conf/iobroker.json');
    return JSON.parse(readFileSync(configFile, 'utf8'));
}

/**
 * Returns the absolute path of the data directory for the current adapter instance.
 * On linux, this is usually `/opt/iobroker/iobroker-data/<adapterName>.<instanceNr>`
 *
 * @param adapterObjectOrNamespace The adapter instance or namespace string (e.g. "myAdapter.0").
 */
export function getAbsoluteInstanceDataDir(adapterObjectOrNamespace: ioBroker.Adapter | string): string {
    return join(
        getAbsoluteDefaultDataDir(),
        typeof adapterObjectOrNamespace === 'string' ? adapterObjectOrNamespace : adapterObjectOrNamespace.namespace,
    );
}

// TODO: Expose some system utilities here, e.g. for installing npm modules (GH#1)

export const EXIT_CODES: ExitCodes = Object.freeze({
    // Create a shallow copy so compact adapters cannot overwrite the dict in js-controller
    ...resolveNamedModule<ExitCodes>('exitCodes', 'EXIT_CODES'),
});
