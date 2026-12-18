import sinon from 'sinon';
import { expect } from 'chai';
import { createRequire } from 'node:module';
import { Writable } from 'node:stream';

const require = createRequire(import.meta.url);
const logger = require('../../helpers/logger.js');

describe('logger', () => {
	const sandbox = sinon.createSandbox();
	let originalNodeEnv;
	let consoleErrorStub;
	let consoleLogStub;

	beforeEach(() => {
		originalNodeEnv = process.env.NODE_ENV;
		consoleErrorStub = sandbox.stub(console, 'error');
		consoleLogStub = sandbox.stub(console, 'log');
	});

	afterEach(() => {
		sandbox.restore();
		if (originalNodeEnv === undefined) {
			delete process.env.NODE_ENV;
		} else {
			process.env.NODE_ENV = originalNodeEnv;
		}
	});

	describe('in production', () => {
		beforeEach(() => {
			process.env.NODE_ENV = 'production';
		});

		it('writes an error as single JSON line with stack trace and backend response body', () => {
			// same shape as the errors of failed backend requests, see createHttpError in api.js
			const error = new Error('Internal Server Error');
			error.name = 'StatusCodeError';
			error.statusCode = 500;
			error.error = { message: 'MongoServerError: connection refused' };
			error.response = { headers: { 'set-cookie': 'secret-cookie' } };

			logger.error('Request failed', { errorId: 'error-id', path: '/schools/' }, error);

			sinon.assert.calledOnce(consoleErrorStub);
			const [line] = consoleErrorStub.firstCall.args;
			expect(line).not.to.include('\n');
			const entry = JSON.parse(line);
			expect(entry).to.include({ level: 'error', message: 'Request failed', errorId: 'error-id', path: '/schools/' });
			expect(entry.timestamp).to.be.a('string');
			expect(entry.error).to.include({ name: 'StatusCodeError', message: 'Internal Server Error', status: 500 });
			expect(entry.error.stack).to.include('logger.test.mjs');
			expect(entry.error.responseBody).to.deep.equal({ message: 'MongoServerError: connection refused' });
			expect(line).not.to.include('secret-cookie');
		});

		it('adds the cause of an error, e.g. of an unreachable backend', () => {
			const cause = new Error('connect ECONNREFUSED 10.1.2.3:3030');
			cause.code = 'ECONNREFUSED';

			logger.error('Request failed', {}, new TypeError('fetch failed', { cause }));

			const entry = JSON.parse(consoleErrorStub.firstCall.args[0]);
			expect(entry.error.message).to.equal('fetch failed');
			expect(entry.error.cause).to.include({ message: 'connect ECONNREFUSED 10.1.2.3:3030', code: 'ECONNREFUSED' });
		});

		it('logs rejection reasons that are not errors', () => {
			logger.error('Unhandled promise rejection', {}, { reason: 'unknown' });

			const entry = JSON.parse(consoleErrorStub.firstCall.args[0]);
			expect(entry.error).to.deep.equal({ message: "{ reason: 'unknown' }" });
		});

		it('writes info entries to stdout', () => {
			logger.info('Started', { port: 3033 });

			sinon.assert.notCalled(consoleErrorStub);
			expect(JSON.parse(consoleLogStub.firstCall.args[0])).to.include({ level: 'info', message: 'Started', port: 3033 });
		});
	});

	describe('in development', () => {
		it('writes human readable output with the original error', () => {
			delete process.env.NODE_ENV;
			const error = new Error('boom');

			logger.warn('Request failed', { errorId: 'error-id' }, error);

			sinon.assert.calledTwice(consoleErrorStub);
			expect(consoleErrorStub.firstCall.args[0]).to.match(/ WARN Request failed$/);
			expect(consoleErrorStub.firstCall.args[1]).to.deep.equal({ errorId: 'error-id' });
			expect(consoleErrorStub.secondCall.args[0]).to.equal(error);
		});
	});

	describe('flush', () => {
		it('resolves after the writes that were started before', async () => {
			let isWritten = false;
			const stream = new Writable({
				write(chunk, encoding, callback) {
					setTimeout(callback, 20);
				},
			});
			stream.write('log entry\n', () => {
				isWritten = true;
			});

			await logger.flush([stream]);

			expect(isWritten).to.equal(true);
		});

		it('resolves after all streams are flushed', async () => {
			const callbacks = [];
			const createStream = () => ({
				write: (chunk, callback) => {
					callbacks.push(callback);
					return true;
				},
			});
			let isFlushed = false;

			const flushing = logger.flush([createStream(), createStream()]).then(() => {
				isFlushed = true;
			});
			callbacks[0]();
			await new Promise((resolve) => setImmediate(resolve));

			expect(isFlushed).to.equal(false);
			callbacks[1]();
			await flushing;
			expect(isFlushed).to.equal(true);
		});
	});
});

