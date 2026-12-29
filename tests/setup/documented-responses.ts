/**
 * Makes every integration test also a test of the API docs: a response with an undocumented
 * status, or with data that differs from the documented schema, becomes a failure.
 */
jest.mock('../../src/utils/api-response', () => {
  const actual = jest.requireActual<typeof import('../../src/utils/api-response')>(
    '../../src/utils/api-response',
  );
  const docs = () =>
    jest.requireActual<typeof import('../../src/docs/operations')>('../../src/docs/operations');
  const find = (res: import('express').Response) => {
    const { method, originalUrl } = res.req;
    return docs().findOperation(method, originalUrl.split('?')[0]!.replace(/^\/api\/v1|\/$/g, ''));
  };

  const sendSuccess: typeof actual.sendSuccess = (res, data, options = {}) => {
    const operation = find(res);
    const status = options.statusCode ?? 200;
    const schema = operation?.responses[status];
    const name = `${res.req.method} ${res.req.originalUrl} (${status})`;
    if (schema === undefined) throw new Error(`Not documented: ${name}`);
    const json = JSON.parse(JSON.stringify(data)) as unknown;
    if (schema === null ? json !== null : !schema.safeParse(json).success) {
      const problem = schema?.safeParse(json).error?.message;
      process.stderr.write(`Differs from the docs: ${name} ${problem}\n`);
      throw new Error(`Differs from the docs: ${name}`);
    }
    if (Boolean(operation!.paginated) !== ('total' in (options.meta ?? {}))) {
      throw new Error(`Wrong pagination in the docs: ${name}`);
    }
    actual.sendSuccess(res, data, options);
  };
  const sendError: typeof actual.sendError = (res, status, ...rest) => {
    const operation = find(res);
    if (operation && status !== 500 && !docs().errorStatuses(operation).includes(status)) {
      process.stderr.write(`Error not documented: ${res.req.method} ${res.req.originalUrl} (${status})\n`);
      status = 500;
    }
    actual.sendError(res, status, ...rest);
  };
  return { ...actual, sendSuccess, sendError };
});
