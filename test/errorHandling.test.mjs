import http from 'node:http';
import sinon from 'sinon';
import jwt from 'jsonwebtoken';
import { expect } from 'chai';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const logger = require('../helpers/logger.js');
const { GENERIC_ERROR_MESSAGE } = require('../helpers/errorHandler.js');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BACKEND_ERROR_MESSAGE = 'MongoServerError: connection to 10.1.2.3:27017 refused';
const JWT_COOKIE = `jwt=${jwt.sign({ userId: 'user-id' }, 'test-secret')}`;

const listen = (server) => new Promise((resolve) => {
	server.listen(0, '127.0.0.1', resolve);
});

const close = (server) => new Promise((resolve, reject) => {
	server.close((error) => (error ? reject(error) : resolve()));
});

// backend that accepts the JWT and knows the current user as superhero
const superheroBackend = (responseForOtherRequests) => (req) => {
	if (req.url.startsWith('/api/v1/authentication')) {
		return { status: 201, body: { accessToken: 'access-token' } };
	}
	if (req.url.startsWith('/api/v1/users/user-id')) {
		return { status: 200, body: { _id: 'user-id', roles: [{ name: 'superhero' }] } };
	}
	return responseForOtherRequests(req);
};

const serverError = () => ({ status: 500, body: { message: BACKEND_ERROR_MESSAGE } });

describe('error handling of the app', () => {
	const sandbox = sinon.createSandbox();
	let backend;
	let backendResponse;
	let server;
	let baseUrl;
	let originalBackendUrl;
	let loggerErrorStub;
	let loggerWarnStub;

	before(async () => {
		backend = http.createServer((req, res) => {
			const { status, body } = backendResponse(req);
			res.statusCode = status;
			res.setHeader('content-type', 'application/json');
			res.end(JSON.stringify(body));
		});
		await listen(backend);
		originalBackendUrl = process.env.BACKEND_URL;
		process.env.BACKEND_URL = `http://127.0.0.1:${backend.address().port}/api/`;

		// required here instead of at the top of the file, because
		// test/controllers/management/managementLogic.test.mjs stubs api() while the test files are loaded
		const app = require('../app.js');
		server = http.createServer(app);
		await listen(server);
		baseUrl = `http://127.0.0.1:${server.address().port}`;
	});

	after(async () => {
		await close(server);
		await close(backend);
		if (originalBackendUrl === undefined) {
			delete process.env.BACKEND_URL;
		} else {
			process.env.BACKEND_URL = originalBackendUrl;
		}
	});

	beforeEach(() => {
		loggerErrorStub = sandbox.stub(logger, 'error');
		loggerWarnStub = sandbox.stub(logger, 'warn');
	});

	afterEach(() => {
		sandbox.restore();
	});

	const request = async (path, headers = {}) => {
		const response = await fetch(`${baseUrl}${path}`, { headers, redirect: 'manual' });

		return { status: response.status, headers: response.headers, body: await response.text() };
	};

	const getErrorId = (body) => body.match(/class="error-id">[^<]*<code>([^<]+)<\/code>/)?.[1];

	const expectNoInternalDetails = (response) => {
		expect(response.body).not.to.include(BACKEND_ERROR_MESSAGE);
		expect(response.body).not.to.include('node_modules');
		expect(response.body).not.to.match(/at .+\.js:\d+:\d+/);
		expect(response.headers.has('error-message')).to.equal(false);
	};

	it('shows only a generic message and an error id if the backend responds with a server error', async () => {
		backendResponse = serverError;

		const response = await request('/base64files/file-id');

		expect(response.status).to.equal(500);
		expect(response.body).to.include(GENERIC_ERROR_MESSAGE);
		expectNoInternalDetails(response);
		const errorId = getErrorId(response.body);
		expect(errorId).to.match(UUID_PATTERN);
		sinon.assert.calledOnceWithMatch(
			loggerErrorStub,
			'Request failed',
			{ errorId, status: 500, method: 'GET', path: '/base64files/file-id' },
			sinon.match({ message: BACKEND_ERROR_MESSAGE, error: { message: BACKEND_ERROR_MESSAGE } }),
		);
	});

	it('shows only a generic message and an error id for application errors', async () => {
		// the controller fails with a TypeError when it reads "data" of null
		backendResponse = () => ({ status: 200, body: null });

		const response = await request('/base64files/file-id');

		expect(response.status).to.equal(500);
		expect(response.body).to.include(GENERIC_ERROR_MESSAGE);
		expect(response.body).not.to.include('Cannot read properties');
		expectNoInternalDetails(response);
		sinon.assert.calledOnceWithMatch(
			loggerErrorStub,
			'Request failed',
			{ errorId: getErrorId(response.body), status: 500 },
			sinon.match.instanceOf(TypeError),
		);
	});

	it('shows the error page instead of crashing if a list page gets a server error of the backend', async () => {
		backendResponse = superheroBackend(serverError);

		const response = await request('/federalstates/', { cookie: JWT_COOKIE });

		expect(response.status).to.equal(500);
		expect(response.body).to.include(GENERIC_ERROR_MESSAGE);
		expectNoInternalDetails(response);
		sinon.assert.calledOnceWithMatch(
			loggerErrorStub,
			'Request failed',
			{ errorId: getErrorId(response.body), path: '/federalstates/', userId: 'user-id' },
		);
	});

	it('shows a notification with a generic message and the error id on pages that handle errors themselves', async () => {
		backendResponse = superheroBackend(serverError);

		const response = await request('/schools/', { cookie: JWT_COOKIE });

		const { errorId } = loggerErrorStub.firstCall.args[1];
		expect(response.body).to.include(`${GENERIC_ERROR_MESSAGE} (Fehler-ID: ${errorId})`);
		expectNoInternalDetails(response);
	});

	it('shows the message of client errors', async () => {
		const response = await request('/does-not-exist');

		expect(response.status).to.equal(404);
		expect(response.body).to.include('Not Found');
		expect(getErrorId(response.body)).to.match(UUID_PATTERN);
		sinon.assert.calledOnceWithMatch(loggerWarnStub, 'Request failed', { status: 404, path: '/does-not-exist' });
		sinon.assert.notCalled(loggerErrorStub);
	});

	describe('medium metadata of CTL tools', () => {
		const path = '/ctltools/medium/metadata?mediumId=medium-id&sourceId=source-id';

		it('passes client errors of the backend to the frontend', async () => {
			const backendError = { type: 'MEDIUM_NOT_FOUND', title: 'Medium Not Found', message: 'Medium not found', code: 404 };
			backendResponse = superheroBackend(() => ({ status: 404, body: backendError }));

			const response = await request(path, { cookie: JWT_COOKIE });

			expect(response.status).to.equal(404);
			expect(JSON.parse(response.body)).to.deep.equal({ error: backendError });
		});

		it('answers server errors of the backend as JSON with a generic message and the error id', async () => {
			backendResponse = superheroBackend(serverError);

			// Accept header of $.getJSON, see static/scripts/ctltools.js
			const response = await request(path, { cookie: JWT_COOKIE, accept: 'application/json, text/javascript, */*; q=0.01' });

			sinon.assert.calledOnceWithMatch(loggerErrorStub, 'Request failed', { status: 500, path: '/ctltools/medium/metadata' });
			const { errorId } = loggerErrorStub.firstCall.args[1];
			expect(errorId).to.match(UUID_PATTERN);
			expect(response.status).to.equal(500);
			expect(response.headers.get('content-type')).to.match(/^application\/json/);
			expect(JSON.parse(response.body)).to.deep.equal({ error: { code: 500, message: GENERIC_ERROR_MESSAGE, errorId } });
			expectNoInternalDetails(response);
		});
	});
});


