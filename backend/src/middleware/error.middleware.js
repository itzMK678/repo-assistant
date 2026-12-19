import { logger, redactSensitiveText, sanitizeErrorForLog } from "../utils/logger.js";

export const notFoundHandler = (req, res) => {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`
  });
};

export const errorHandler = (error, req, res, next) => {
  logger.error("Server error:", {
    method: req?.method,
    path: req?.originalUrl,
    ...sanitizeErrorForLog(error),
  });

  const rawStatus =
    error.statusCode ||
    error.status ||
    error.response?.status ||
    500;

  const statusCode =
    Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599
      ? rawStatus
      : 500;

  const isProviderError = error.name === "ProviderError";
  const rawMessage = isProviderError
    ? error.message
    : error.response?.data?.message ||
      error.message ||
      "Internal server error";

  const message = redactSensitiveText(rawMessage);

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