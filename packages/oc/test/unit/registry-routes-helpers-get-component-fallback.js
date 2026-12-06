const expect = require('chai').expect;
const injectr = require('injectr');
const sinon = require('sinon');

describe('registry : routes : helpers : get-component-fallback', () => {
  it('should not forward accept-encoding header when fetching from fallback registry', (done) => {
    const requestStub = sinon.stub().resolves({
      statusCode: 200,
      body: {
        json: sinon.stub().resolves([
          {
            status: 200,
            response: { name: 'my-component' }
          }
        ])
      }
    });

    const getComponentFallback = injectr(
      '../../dist/registry/routes/helpers/get-component-fallback.js',
      {
        undici: {
          request: requestStub
        }
      },
      { URL }
    );

    getComponentFallback.getComponent(
      'http://localhost:4000/',
      {
        'accept-encoding': 'gzip, deflate, br',
        'content-type': 'application/json',
        'x-custom-header': 'test-value'
      },
      { name: 'my-component', version: '1.0.0', parameters: {} },
      (result) => {
        expect(result).to.eql({
          status: 200,
          response: { name: 'my-component' }
        });

        const requestHeaders = requestStub.getCall(0).args[1].headers;

        expect(requestHeaders['accept-encoding']).to.equal(undefined);
        expect(requestHeaders['content-type']).to.equal(undefined);
        expect(requestHeaders['Content-Type']).to.equal('application/json');
        expect(requestHeaders['x-custom-header']).to.equal('test-value');

        done();
      }
    );
  });

  describe('getComponentInfo', () => {
    const fallbackRegistryUrl = 'https://fallback.example.com/registry/';

    const load = (requestStub) =>
      injectr(
        '../../dist/registry/routes/helpers/get-component-fallback.js',
        { undici: { request: requestStub } },
        { URL }
      );

    const getInfo = (requestStub, params) =>
      new Promise((resolve) => {
        load(requestStub).getComponentInfo(
          { fallbackRegistryUrl },
          { params, headers: {} },
          {},
          'not found',
          (err, data) => resolve({ err, data })
        );
      });

    it('requests the component from the fallback registry', async () => {
      const requestStub = sinon.stub().resolves({
        statusCode: 200,
        body: { text: sinon.stub().resolves('{"name":"my-component"}') }
      });

      const { err, data } = await getInfo(requestStub, {
        componentName: 'my-component',
        componentVersion: '1.0.0'
      });

      expect(err).to.equal(null);
      expect(data).to.eql({ name: 'my-component' });
      expect(requestStub.getCall(0).args[0]).to.equal(
        'https://fallback.example.com/registry/my-component/1.0.0/~info'
      );
    });

    [
      'http:169.254.169.254',
      'http:localhost:6379',
      'file:///etc/passwd',
      'gopher:x',
      '//evil.example.com',
      '..'
    ].forEach((componentName) => {
      it(`does not request anything for component name ${componentName}`, async () => {
        const requestStub = sinon.stub();

        const { err } = await getInfo(requestStub, { componentName });

        expect(requestStub.called).to.equal(false);
        expect(err).to.eql({
          registryError: 'not found',
          fallbackError: 'Invalid component name or version'
        });
      });
    });

    ['../..', '%2e%2e/%2e%2e'].forEach((componentVersion) => {
      it(`does not request outside the registry for version ${componentVersion}`, async () => {
        const requestStub = sinon.stub();

        const { err } = await getInfo(requestStub, {
          componentName: 'my-component',
          componentVersion
        });

        expect(requestStub.called).to.equal(false);
        expect(err.fallbackError).to.equal('Invalid component name or version');
      });
    });

    it('returns an error instead of throwing when the connection fails', async () => {
      const requestStub = sinon.stub().rejects(new Error('connect ECONNREFUSED'));

      const { err } = await getInfo(requestStub, {
        componentName: 'my-component'
      });

      expect(err).to.eql({
        registryError: 'not found',
        fallbackError: 'Error: connect ECONNREFUSED'
      });
    });
  });
});
