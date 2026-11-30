/**
 * Handle unmatched HTTP routes with a consistent JSON 404 response.
 */
export function notFoundHandler(req, res) {
  return res.status(404).json({
    error: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

/**
 * Centralized Express error handler preventing stack-trace leaks in responses.
 */
export function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Malformed JSON request body.' });
  }

  console.error('[HTTP Error]', err);
  return res.status(err?.status || 500).json({
    error: err?.status && err.status < 500 ? err.message : 'Internal server error.',
  });
}
