export interface ErrorDetail {
  path: string;
  message: string;
}

/** An expected failure whose message is safe to show to the client. */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly errors: ErrorDetail[] = [],
  ) {
    super(message);
    this.name = 'AppError';
  }
}
