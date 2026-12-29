import { z } from 'zod';
import { errorStatuses, operations, type Operation } from './operations';

type Json = Record<string, unknown>;

const ERRORS: Record<number, string> = {
  400: 'The request is not valid. `errors` names the fields',
  401: 'Missing, invalid or expired login',
  403: 'Not allowed for this role or account',
  404: 'Not found, or not yours',
  409: 'Not possible in the current state',
  422: 'This Idempotency-Key was used for a different request',
  429: 'Too many requests. Try again later',
  502: 'Razorpay is not responding',
  503: 'The database is down, or payments are not configured',
};

const errorSchema = z
  .strictObject({
    success: z.literal(false),
    message: z.string(),
    errors: z.array(z.strictObject({ path: z.string(), message: z.string() })),
  })
  .meta({ id: 'Error' });

const paginationMeta = z.strictObject({
  page: z.number().int(),
  limit: z.number().int(),
  total: z.number().int(),
  totalPages: z.number().int(),
});

/** Builds the OpenAPI document from the same Zod schemas that check every request. */
export function buildOpenApi(): Json {
  const schemas: Json = {};

  function toJson(schema: z.ZodType): Json {
    const { $schema: _dialect, $defs, ...json } = z.toJSONSchema(schema, {
      io: 'input',
      override: ({ jsonSchema }) => {
        // Zod's exact date patterns are correct but unreadable.
        if (jsonSchema.format === 'date-time') delete jsonSchema.pattern;
        if (JSON.stringify(jsonSchema.allOf ?? '').includes('-02-29')) {
          delete jsonSchema.allOf;
          jsonSchema.format = 'date';
        }
      },
    });
    const move = (value: unknown): Json =>
      JSON.parse(JSON.stringify(value).replaceAll('#/$defs/', '#/components/schemas/')) as Json;
    Object.assign(schemas, move($defs ?? {}));
    return move(json);
  }

  function parameters(schema: z.ZodType | undefined, place: 'path' | 'query' | 'header'): Json[] {
    if (!schema) return [];
    const { properties = {}, required = [] } = toJson(schema) as {
      properties?: Record<string, Json>;
      required?: string[];
    };
    return Object.entries(properties).map(([name, property]) => ({
      name,
      in: place,
      required: place === 'path' || required.includes(name),
      schema: property,
    }));
  }

  const envelope = (operation: Operation, data: z.ZodType | null) =>
    z.strictObject({
      success: z.literal(true),
      message: z.string(),
      data: data ?? z.null(),
      meta: operation.paginated ? paginationMeta : z.strictObject({}),
    });
  const content = (schema: Json, example?: object) => ({
    'application/json': { schema, ...(example && { example }) },
  });

  function describe(operation: Operation): Json {
    const { access, body, example, tag, summary, responses } = operation;
    const who =
      access === 'public'
        ? 'No login needed.'
        : access === 'optional'
          ? 'No login needed. Staff see more.'
          : `For: ${access.join(', ')}.`;
    return {
      tags: [tag],
      summary,
      description: [operation.description, who].filter(Boolean).join('\n\n'),
      ...(access !== 'public' && {
        security: access === 'optional' ? [{}, { accessToken: [] }] : [{ accessToken: [] }],
      }),
      parameters: [
        ...parameters(operation.params, 'path'),
        ...parameters(operation.query, 'query'),
        ...parameters(operation.headers, 'header'),
      ],
      ...(body && { requestBody: { required: true, content: content(toJson(body), example) } }),
      responses: Object.fromEntries([
        ...Object.entries(responses).map(([status, data]) => [
          status,
          { description: 'Success', content: content(toJson(envelope(operation, data))) },
        ]),
        ...errorStatuses(operation).map((status) => [
          status,
          {
            description: ERRORS[status],
            content: content({ $ref: '#/components/schemas/Error' }),
          },
        ]),
      ]),
    };
  }

  const paths: Record<string, Json> = {};
  for (const operation of operations) {
    const path = operation.path.replace(/:(\w+)/g, '{$1}');
    (paths[path] ??= {})[operation.method] = describe(operation);
  }
  toJson(z.object({ error: errorSchema })); // adds "Error" to the schemas

  return {
    openapi: '3.1.0',
    info: {
      title: 'CommerceHub API',
      version: '1.0.0',
      description:
        'E-commerce management and order processing.\n\nLog in, copy `accessToken` from the response, and paste it under **Authorize**. All prices are whole paise: `49900` is ₹499.00.',
    },
    servers: [{ url: '/api/v1' }],
    tags: [...new Set(operations.map(({ tag }) => tag))].map((name) => ({ name })),
    paths,
    components: {
      schemas,
      securitySchemes: { accessToken: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    },
  };
}
