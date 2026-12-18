const { inspect } = require('node:util');

const MAX_CAUSE_DEPTH = 3;

const isProduction = () => process.env.NODE_ENV === 'production';

/**
 * Converts an error (or any other thrown value) into a plain object for the log.
 * Of failed backend requests only the response body is added, never request options or headers,
 * so JWTs and API keys can not end up in the log.
 */
const serializeError = (error, depth = 0) => {
    if (!(error instanceof Error)) {
        return { message: typeof error === 'string' ? error : inspect(error, { depth: 2, breakLength: Infinity }) };
    }

    const serialized = {
        name: error.name,
        message: error.message,
        stack: error.stack,
    };

    if (error.code !== undefined) {
        serialized.code = error.code;
    }

    const status = error.status ?? error.statusCode;
    if (status !== undefined) {
        serialized.status = status;
    }

    if (error.error !== undefined) {
        // response body of a failed backend request, see createHttpError in api.js
        serialized.responseBody = error.error;
    }

    if (error.cause !== undefined && depth < MAX_CAUSE_DEPTH) {
        // e.g. ECONNREFUSED of a failed fetch
        serialized.cause = serializeError(error.cause, depth + 1);
    }

    return serialized;
};

const toJson = (entry) => {
    try {
        return JSON.stringify(entry);
    } catch (serializationError) {
        const { timestamp, level, message, errorId } = entry;

        return JSON.stringify({ timestamp, level, message, errorId, serializationError: serializationError.message });
    }
};

/**
 * Writes to stdout/stderr of the container, which is not reachable from outside.
 * In production every entry is a single JSON line, so log collectors keep a stack trace in one entry.
 * Otherwise the output is formatted for humans.
 */
const write = (level, message, context = {}, error = undefined) => {
    const output = level === 'info' ? console.log : console.error;
    const timestamp = new Date().toISOString();

    if (isProduction()) {
        const entry = { timestamp, level, message, ...context };
        if (error !== undefined) {
            entry.error = serializeError(error);
        }

        output(toJson(entry));
        return;
    }

    output(`${timestamp} ${level.toUpperCase()} ${message}`, context);
    if (error !== undefined) {
        output(error);
    }
};

/**
 * Resolves when everything that was written to the streams so far is handed over to the operating system.
 * Writes to pipes can be asynchronous, so process.exit() right after logging could cut off log entries.
 */
const flush = (streams = [process.stdout, process.stderr]) => Promise.all(
    streams.map((stream) => new Promise((resolve) => {
        // the callback of a write is called after all writes that were started before
        stream.write('', () => resolve());
    })),
);

module.exports = {
    serializeError,
    flush,
    info: (message, context, error) => write('info', message, context, error),
    warn: (message, context, error) => write('warn', message, context, error),
    error: (message, context, error) => write('error', message, context, error),
};

