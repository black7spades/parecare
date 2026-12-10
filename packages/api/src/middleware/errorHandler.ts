import { Request, Response, NextFunction } from 'express';

interface AppError extends Error {
  status?: number;
  code?: string;
}

export function errorHandler(
  err: AppError,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  // A file over the upload limit, or a form the upload could not take,
  // answered in words rather than as a server fault.
  if (err.name === 'MulterError') {
    const tooBig = err.code === 'LIMIT_FILE_SIZE';
    const reading = /\/ingest(\/|$|\?)/.test(req.originalUrl);
    res.status(tooBig ? 413 : 400).json({
      error: tooBig
        ? reading
          ? 'That file is too big for Pare to read. Files up to 25 MB can be read. File it without reading instead, or upload a smaller copy.'
          : 'That file is too big. Files up to 50 MB can be uploaded. Try a smaller copy, such as a photo of each page.'
        : 'The file did not come through. Choose it again and upload once more.',
      code: tooBig ? 'FILE_TOO_LARGE' : 'UPLOAD_ERROR',
    });
    return;
  }

  const status = err.status ?? 500;
  const code = err.code ?? 'INTERNAL_ERROR';

  if (status >= 500) {
    console.error('Unhandled error:', err);
  }

  res.status(status).json({
    error: err.message ?? 'An unexpected error occurred',
    code,
  });
}

export function notFound(_req: Request, res: Response): void {
  res.status(404).json({ error: 'Route not found', code: 'NOT_FOUND' });
}
