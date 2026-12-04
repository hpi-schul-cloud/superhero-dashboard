import http from 'node:http';
import { expect } from 'chai';
import { createRequire } from 'node:module';

describe('users controller role update', () => {
  const require = createRequire(import.meta.url);
  let server;
  let port;
  let request;
  let updateHandler;

  before(() => {
    const usersController = require('../../controllers/users.js');
    const route = usersController.stack.find((layer) => layer.route?.path === '/:id' && layer.route.methods.patch);
    updateHandler = route.route.stack[0].handle;
  });

  beforeEach(async () => {
    server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        request = {
          method: req.method,
          url: req.url,
          authorization: req.headers.authorization,
          body: Buffer.concat(chunks).toString(),
        };
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true }));
      });
    });

    await new Promise((resolve) => {
      server.listen(0, () => {
        port = server.address().port;
        resolve();
      });
    });
    process.env.ADMIN_API_URL = `http://127.0.0.1:${port}/admin/api/`;
  });

  afterEach(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it('sends selected roles to the Admin API with the current JWT', async () => {
    const req = {
      params: { id: 'target-user' },
      body: { roles: ['teacher'] },
      cookies: { jwt: 'superhero-token' },
      header: () => '/users',
    };
    const res = { redirect: (url) => expect(url).to.equal('/users') };

    await updateHandler(req, res, (error) => {
      throw error;
    });

    expect(request.method).to.equal('PATCH');
    expect(request.url).to.equal('/admin/api/v1/admin/users/target-user/roles');
    expect(request.authorization).to.equal('Bearer superhero-token');
    expect(JSON.parse(request.body)).to.deep.equal({ roleNames: ['teacher'] });
  });

  it('normalizes a single selected role to an array', async () => {
    const req = {
      params: { id: 'target-user' },
      body: { roles: 'teacher' },
      cookies: { jwt: 'superhero-token' },
      header: () => '/users',
    };
    const res = { redirect: (url) => expect(url).to.equal('/users') };

    await updateHandler(req, res, (error) => {
      throw error;
    });

    expect(JSON.parse(request.body)).to.deep.equal({ roleNames: ['teacher'] });
  });
});
