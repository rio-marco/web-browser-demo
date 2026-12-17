import type { NextFunction, Request, Response } from 'express';

export class AppError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function asyncHandler<T extends (req: Request, res: Response, next: NextFunction) => Promise<any>>(fn: T) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
}

export function errorMiddleware(err: any, _req: Request, res: Response, _next: NextFunction) {
  void _next;
  const isBodyParserError = err?.type === 'entity.too.large' || err?.type === 'entity.parse.failed';
  const status = typeof err?.statusCode === 'number'
    ? err.statusCode
    : isBodyParserError && typeof err?.status === 'number' ? err.status : 500;
  const isOperational = typeof err?.statusCode === 'number' || isBodyParserError;
  const message = isOperational
    ? (err?.type === 'entity.too.large'
      ? 'Request body is too large.'
      : err?.type === 'entity.parse.failed' ? 'Request body contains invalid JSON.' : err?.message || 'Request failed.')
    : 'An unexpected server error occurred.';
  if (status >= 500) {
    // log minimal info, no sensitive payloads
    console.error('[server error]', err?.message || err);
  }
  res.status(status).json({ error: message });
}
