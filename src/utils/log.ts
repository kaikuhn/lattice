/**
 * Logging helpers. Messages are prefixed with `lattice:` and filtered by the
 * `log-level` setting, which is read live so changes apply without a restart.
 */

// simplified log4j levels
export enum LOG_LEVELS {
    OFF,
    ERROR,
    WARN,
    INFO,
    DEBUG,
}

let _level = 0;

/**
 * Reads the log level from `settings` and keeps it in sync. Returns a function
 * that disconnects the change handler; call it on disable.
 */
export function init_log_level(settings: any): () => void {
    if (!settings) return () => { };
    _level = settings.get_uint('log-level');
    const id = settings.connect('changed::log-level', () => {
        _level = settings.get_uint('log-level');
    });
    return () => { if (id) settings.disconnect(id); };
}

/** parse level at runtime so we don't have to restart extension */
export function log_level() {
    return _level;
}

/** Logs unconditionally, regardless of the log level. */
export function log(text: string) {
    console.log('lattice: ' + text);
}

export function error(text: string) {
    if (log_level() > LOG_LEVELS.OFF) console.error(`lattice: \x1b[31m[ERROR]\x1b[0m ${text}`);
}

export function warn(text: string) {
    if (log_level() > LOG_LEVELS.ERROR) console.warn(`lattice: \x1b[33m[WARN]\x1b[0m ${text}`);
}

export function info(text: string) {
    if (log_level() > LOG_LEVELS.WARN) console.log(`lattice: \x1b[32m[INFO]\x1b[0m ${text}`);
}

export function debug(text: string) {
    if (log_level() > LOG_LEVELS.INFO) console.log(`lattice: \x1b[36m[DEBUG]\x1b[0m ${text}`);
}
