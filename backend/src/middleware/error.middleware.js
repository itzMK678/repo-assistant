export const notFoundHandler = (req, res) => {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`
  });
};

export const errorHandler = (error, req, res, next) => {
  console.error("Server error:", error);

  const statusCode =
    error.statusCode ||
    error.status ||
    error.response?.status ||
    500;

  const isProviderError = error.name === "ProviderError";
  const message = isProviderError
    ? error.message
    : error.response?.data?.message ||
      error.message ||
      "Internal server error";

  if (statusCode === 429 && error.retryAfterSeconds) {
    res.set("Retry-After", String(error.retryAfterSeconds));
  }

  res.status(statusCode).json({
    success: false,
    message,
    ...(error.code ? { code: error.code } : {}),
    ...(error.limitType ? { limitType: error.limitType } : {}),
    ...(error.retryAfterSeconds
      ? { retryAfterSeconds: error.retryAfterSeconds }
      : {}),
  });
};