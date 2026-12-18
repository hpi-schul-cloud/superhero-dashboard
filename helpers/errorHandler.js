const { randomUUID } = require('node:crypto');
const { STATUS_CODES } = require('node:http');
const logger = require('./logger');

const GENERIC_ERROR_MESSAGE = 'Es ist ein unerwarteter Fehler aufgetreten. Bitte versuche es später erneut.';

/**
 * Errors of the application can define a status (e.g. 404, see app.js), errors of failed backend requests
 * have the status of the backend response (see createHttpError in api.js).
 * Everything else (TypeError, unreachable backend, ...) is an unexpected error and results in 500.
 */
const getErrorStatus = (error) => {
    const status = error?.status ?? error?.statusCode;

    return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
};

/**
 * Only messages of client errors (4xx) are shown to the user, e.g. "Not Found" or validation messages of the backend.
 * Messages of server errors (5xx) and unexpected errors can contain internal details like
 * file paths, hosts or database errors and are replaced by a generic message.
 */
const getPublicErrorMessage = (error, status) => {
    if (status >= 500) {
        return GENERIC_ERROR_MESSAGE;
    }

    if (error?.expose !== false && typeof error?.message === 'string' && error.message.trim() !== '') {
        return error.message;
    }

    return STATUS_CODES[status];
};

/**
 * Logs the error details with a unique error id and returns only the information that may be shown to the user.
 * The error id allows to find the log entry of an error reported by a user.
 */
const logRequestError = (error, req, res) => {
    const errorId = randomUUID();
    const status = getErrorStatus(error);
    const context = {
        errorId,
        status,
        method: req.method,
        // without query string, because it can contain personal data like searched names
        path: (req.originalUrl || req.url || '').split('?')[0],
        userId: res.locals?.currentUser?._id,
    };

    if (status >= 500) {
        logger.error('Request failed', context, error);
    } else {
        logger.warn('Request failed', context, error);
    }

    return { errorId, status, message: getPublicErrorMessage(error, status) };
};

/**
 * For controllers that show an error as notification on their own page instead of using the error page.
 */
const createErrorNotification = (error, req, res) => {
    const { errorId, message } = logRequestError(error, req, res);

    return { type: 'danger', message: `${message} (Fehler-ID: ${errorId})` };
};

/**
 * For endpoints that are called by scripts of the frontend (e.g. with $.getJSON) and answer with JSON.
 * Like the error page, the response only contains the status, a message without internal details and the error id.
 */
const sendJsonError = (error, req, res, next) => {
    if (res.headersSent) {
        // the central error handler logs the error and closes the connection
        next(error);
        return;
    }

    const { errorId, status, message } = logRequestError(error, req, res);

    res.status(status).json({ error: { code: status, message, errorId } });
};

/**
 * Central express error handler for application errors and failed backend requests.
 * The user only gets the status, a message without internal details and the error id.
 */
const errorHandler = (error, req, res, next) => {
    const { errorId, status, message } = logRequestError(error, req, res);

    if (res.headersSent) {
        // the response is already (partially) sent, the default express error handler closes the connection
        return next(error);
    }

    const locals = { status, message, errorId, loggedin: Boolean(res.locals?.currentUser) };

    res.status(status);
    res.render('lib/error', locals, (renderError, html) => {
        if (renderError) {
            logger.error('Rendering the error page failed', { errorId }, renderError);
            res.type('text/plain').send(`${status} - ${message} (Fehler-ID: ${errorId})`);
            return;
        }

        res.send(html);
    });
};

module.exports = {
    GENERIC_ERROR_MESSAGE,
    getErrorStatus,
    getPublicErrorMessage,
    logRequestError,
    createErrorNotification,
    sendJsonError,
    errorHandler,
};

