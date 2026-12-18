import sinon from 'sinon';
import { expect } from 'chai';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const logger = require('../../helpers/logger.js');
const { errorHandler, createErrorNotification, sendJsonError, GENERIC_ERROR_MESSAGE } = require('../../helpers/errorHandler.js');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// same shape as the errors of failed backend requests, see createHttpError in api.js
const createBackendError = (statusCode, message) => {
	const error = new Error(message);
	error.name = 'StatusCodeError';
	error.status = statusCode;
	error.statusCode = statusCode;
	error.error = { message };
	return error;
};

describe('error handler', () => {
	const sandbox = sinon.createSandbox();
	let req;
	let res;
	let next;
	let loggerErrorStub;
	let loggerWarnStub;

	beforeEach(() => {
		loggerErrorStub = sandbox.stub(logger, 'error');
		loggerWarnStub = sandbox.stub(logger, 'warn');
		req = { method: 'GET', originalUrl: '/users/search?q=Max+Mustermann' };
		res = {
			headersSent: false,
			locals: {},
			status: sandbox.stub().returnsThis(),
			type: sandbox.stub().returnsThis(),
			send: sandbox.stub().returnsThis(),
			json: sandbox.stub().returnsThis(),
			render: sandbox.stub().callsFake((view, locals, callback) => callback(null, '<html>error page</html>')),
		};
		next = sandbox.stub();
	});

	afterEach(() => {
		sandbox.restore();
	});

	const getRenderedLocals = () => res.render.firstCall.args[1];

	describe('for application errors', () => {
		it('renders the error page with status 500 and a generic message', () => {
			errorHandler(new TypeError("Cannot read properties of undefined (reading 'data')"), req, res, next);

			sinon.assert.calledOnceWithExactly(res.status, 500);
			expect(res.render.firstCall.args[0]).to.equal('lib/error');
			expect(getRenderedLocals()).to.deep.include({ status: 500, message: GENERIC_ERROR_MESSAGE, loggedin: false });
			sinon.assert.calledOnceWithExactly(res.send, '<html>error page</html>');
		});

		it('does not pass the error itself to the template', () => {
			errorHandler(new TypeError('secret detail'), req, res, next);

			expect(getRenderedLocals()).to.have.all.keys('status', 'message', 'errorId', 'loggedin');
			expect(JSON.stringify(getRenderedLocals())).not.to.include('secret detail');
		});

		it('logs the error with the error id that is shown to the user', () => {
			const error = new TypeError('secret detail');

			errorHandler(error, req, res, next);

			const { errorId } = getRenderedLocals();
			expect(errorId).to.match(UUID_PATTERN);
			sinon.assert.calledOnceWithExactly(
				loggerErrorStub,
				'Request failed',
				{ errorId, status: 500, method: 'GET', path: '/users/search', userId: undefined },
				error,
			);
			sinon.assert.notCalled(loggerWarnStub);
		});

		it('uses a new error id for every error', () => {
			errorHandler(new Error('first'), req, res, next);
			errorHandler(new Error('second'), req, res, next);

			expect(res.render.firstCall.args[1].errorId).not.to.equal(res.render.secondCall.args[1].errorId);
		});

		it('logs the current user and shows the error page for logged in users', () => {
			res.locals.currentUser = { _id: 'user-id' };

			errorHandler(new Error('boom'), req, res, next);

			expect(getRenderedLocals().loggedin).to.equal(true);
			sinon.assert.calledOnceWithMatch(loggerErrorStub, 'Request failed', { userId: 'user-id' });
		});

		it('shows the message of errors with a client error status and logs them as warning', () => {
			const error = new Error('Not Found');
			error.status = 404;

			errorHandler(error, req, res, next);

			sinon.assert.calledOnceWithExactly(res.status, 404);
			expect(getRenderedLocals().message).to.equal('Not Found');
			sinon.assert.calledOnceWithMatch(loggerWarnStub, 'Request failed', { status: 404 }, error);
			sinon.assert.notCalled(loggerErrorStub);
		});

		it('does not show the message of client errors that should not be exposed', () => {
			const error = new Error('internal detail');
			error.status = 400;
			error.expose = false;

			errorHandler(error, req, res, next);

			expect(getRenderedLocals().message).to.equal('Bad Request');
		});

		it('handles invalid status codes as server error', () => {
			const error = new Error('internal detail');
			error.status = 200;

			errorHandler(error, req, res, next);

			sinon.assert.calledOnceWithExactly(res.status, 500);
			expect(getRenderedLocals().message).to.equal(GENERIC_ERROR_MESSAGE);
		});
	});

	describe('for failed backend requests', () => {
		it('hides the message of server errors', () => {
			const error = createBackendError(500, 'MongoServerError: connection to 10.1.2.3:27017 refused');

			errorHandler(error, req, res, next);

			sinon.assert.calledOnceWithExactly(res.status, 500);
			expect(getRenderedLocals().message).to.equal(GENERIC_ERROR_MESSAGE);
			sinon.assert.calledOnceWithMatch(loggerErrorStub, 'Request failed', { status: 500 }, error);
		});

		it('keeps the status of other server errors', () => {
			errorHandler(createBackendError(503, 'upstream connect error'), req, res, next);

			sinon.assert.calledOnceWithExactly(res.status, 503);
			expect(getRenderedLocals().message).to.equal(GENERIC_ERROR_MESSAGE);
		});

		it('shows the message of client errors', () => {
			const error = createBackendError(400, 'Die E-Mail-Adresse ist bereits vergeben.');

			errorHandler(error, req, res, next);

			sinon.assert.calledOnceWithExactly(res.status, 400);
			expect(getRenderedLocals().message).to.equal('Die E-Mail-Adresse ist bereits vergeben.');
			sinon.assert.calledOnceWithMatch(loggerWarnStub, 'Request failed', { status: 400 }, error);
		});

		it('handles an unreachable backend as server error', () => {
			const error = new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 10.1.2.3:3030') });

			errorHandler(error, req, res, next);

			sinon.assert.calledOnceWithExactly(res.status, 500);
			expect(getRenderedLocals().message).to.equal(GENERIC_ERROR_MESSAGE);
		});
	});

	it('answers with plain text without details if the error page can not be rendered', () => {
		const renderError = new Error('template error in /app/views/lib/error.hbs');
		res.render = sandbox.stub().callsFake((view, locals, callback) => callback(renderError));

		errorHandler(new Error('secret detail'), req, res, next);

		const { errorId } = loggerErrorStub.firstCall.args[1];
		sinon.assert.calledOnceWithExactly(res.status, 500);
		sinon.assert.calledOnceWithExactly(res.type, 'text/plain');
		sinon.assert.calledOnceWithExactly(res.send, `500 - ${GENERIC_ERROR_MESSAGE} (Fehler-ID: ${errorId})`);
		sinon.assert.calledWithExactly(loggerErrorStub, 'Rendering the error page failed', { errorId }, renderError);
	});

	it('logs the error and delegates to the default express error handler if the response is already sent', () => {
		res.headersSent = true;
		const error = new Error('stream failed');

		errorHandler(error, req, res, next);

		sinon.assert.calledOnceWithExactly(next, error);
		sinon.assert.notCalled(res.render);
		sinon.assert.calledOnceWithMatch(loggerErrorStub, 'Request failed', { status: 500 }, error);
	});

	describe('createErrorNotification', () => {
		it('returns a generic message with the error id for server errors', () => {
			const notification = createErrorNotification(createBackendError(500, 'internal detail'), req, res);

			const { errorId } = loggerErrorStub.firstCall.args[1];
			expect(notification).to.deep.equal({
				type: 'danger',
				message: `${GENERIC_ERROR_MESSAGE} (Fehler-ID: ${errorId})`,
			});
		});

		it('returns the message of client errors with the error id', () => {
			const notification = createErrorNotification(createBackendError(403, 'Dein Passwort ist nicht korrekt.'), req, res);

			const { errorId } = loggerWarnStub.firstCall.args[1];
			expect(notification).to.deep.equal({
				type: 'danger',
				message: `Dein Passwort ist nicht korrekt. (Fehler-ID: ${errorId})`,
			});
		});
	});

	describe('sendJsonError', () => {
		it('answers server errors as JSON with a generic message and the error id', () => {
			const error = createBackendError(500, 'MongoServerError: connection to 10.1.2.3:27017 refused');

			sendJsonError(error, req, res, next);

			const { errorId } = loggerErrorStub.firstCall.args[1];
			expect(errorId).to.match(UUID_PATTERN);
			sinon.assert.calledOnceWithExactly(res.status, 500);
			sinon.assert.calledOnceWithExactly(res.json, { error: { code: 500, message: GENERIC_ERROR_MESSAGE, errorId } });
			sinon.assert.calledOnceWithMatch(loggerErrorStub, 'Request failed', { status: 500 }, error);
			sinon.assert.notCalled(next);
		});

		it('answers unexpected errors with status 500', () => {
			sendJsonError(new TypeError('fetch failed'), req, res, next);

			sinon.assert.calledOnceWithExactly(res.status, 500);
			expect(res.json.firstCall.args[0].error.message).to.equal(GENERIC_ERROR_MESSAGE);
		});

		it('delegates to the error handler without logging twice if the response is already sent', () => {
			res.headersSent = true;
			const error = new Error('stream failed');

			sendJsonError(error, req, res, next);

			sinon.assert.calledOnceWithExactly(next, error);
			sinon.assert.notCalled(res.json);
			sinon.assert.notCalled(loggerErrorStub);
		});
	});
});

