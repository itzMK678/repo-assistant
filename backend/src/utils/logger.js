const SENSITIVE_PATTERNS = [
    /(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
    /(Authorization["']?\s*[:=]\s*["']?)[A-Za-z0-9\-._~+/ ]+/gi,
    /\b(gh[opusr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,})\b/g,
];

export function redactSensitiveText(value) {
    if (typeof value !== "string") {
        return value;
    }
    let sanitized = value;
    for (const pattern of SENSITIVE_PATTERNS) {
        sanitized = sanitized.replace(pattern, (match, prefix) =>
            prefix ? `${prefix}[REDACTED]` : "[REDACTED]"
        );
    }
    return sanitized;
}

export function sanitizeErrorForLog(error) {
    if (!error) {
        return { message: "Unknown error" };
    }
    return {
        name: error.name || "Error",
        message: redactSensitiveText(error.message || "Unknown error"),
        statusCode: error.statusCode || error.status || error.response?.status || 500,
        ...(error.code ? { code: error.code } : {}),
    };
}

export const logger = {
    info: (...args) => console.log(new Date().toISOString(), "[INFO]", ...args),
    warn: (...args) => console.warn(new Date().toISOString(), "[WARN]", ...args),
    error: (...args) => console.error(new Date().toISOString(), "[ERROR]", ...args),
    debug: (...args) => {
        if (process.env.DEBUG || process.env.NODE_ENV === "development") {
            console.log(new Date().toISOString(), "[DEBUG]", ...args);
        }
    },
};
