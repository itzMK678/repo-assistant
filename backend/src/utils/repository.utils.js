const IGNORED_DIRECTORIES = new Set([
    "node_modules",
    ".git",
    ".next",
    "dist",
    "build",
    "coverage",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache"
]);

const IMPORTANT_FILES = new Set([
    "package.json",
    "package-lock.json",
    "README.md",
    "requirements.txt",
    "pyproject.toml",
    "setup.py",
    "setup.cfg",
    "Pipfile",
    "Dockerfile",
    "docker-compose.yml",
    "docker-compose.yaml",
    "Makefile",
    ".gitignore",
    ".dockerignore",
    "next.config.js",
    "next.config.mjs",
    "next.config.ts",
    "vite.config.js",
    "vite.config.mjs",
    "vite.config.ts",
    "tailwind.config.js",
    "tailwind.config.mjs",
    "tailwind.config.ts",
    "postcss.config.js",
    "postcss.config.mjs",
    "eslint.config.js",
    "eslint.config.mjs",
    ".eslintrc",
    ".eslintrc.json",
    ".eslintrc.js",
    ".prettierrc",
    ".prettierrc.json",
    "babel.config.js",
    "webpack.config.js",
    "jest.config.js",
    "jest.config.ts",
    "vitest.config.js",
    "vitest.config.ts",
    "tsconfig.json",
    "jsconfig.json",
    "go.mod",
    "Cargo.toml",
    "pom.xml",
    "build.gradle",
    "index.html",
    ".env.example"
]);

const EXTENSIONLESS_CONFIG_FILES = new Set([
    "Dockerfile",
    "Makefile",
    "Procfile",
    ".gitignore",
    ".dockerignore",
    ".eslintrc",
    ".prettierrc",
    ".babelrc",
    ".npmrc",
    ".nvmrc"
]);

const BINARY_EXTENSIONS = new Set([
    "png", "jpg", "jpeg", "gif", "webp", "ico", "bmp", "tiff",
    "woff", "woff2", "ttf", "otf", "eot",
    "mp3", "mp4", "wav", "ogg", "webm", "avi", "mov",
    "pdf", "zip", "tar", "gz", "bz2", "7z", "rar",
    "exe", "dll", "so", "dylib", "bin", "wasm", "pyc", "class", "jar"
]);

export function isIgnoredPath(path) {
    if (!path) return true;
    const parts = path.split("/");

    return parts.some((part) =>
        IGNORED_DIRECTORIES.has(part)
    );
}

export function isImportantFile(path) {
    if (!path) return false;
    const fileName = path.split("/").pop();

    return IMPORTANT_FILES.has(fileName);
}

export function getFileExtension(path) {
    if (!path) return null;
    const fileName = path.split("/").pop();

    if (!fileName || !fileName.includes(".")) {
        return null;
    }

    const lastDot = fileName.lastIndexOf(".");
    if (lastDot <= 0) {
        // Dotfiles like ".gitignore" or ".env" without another dot
        return null;
    }

    return fileName.substring(lastDot + 1).toLowerCase();
}

export function isBinaryExtension(path) {
    const extension = getFileExtension(path);
    return extension ? BINARY_EXTENSIONS.has(extension) : false;
}

export function isPotentialCodeFile(path) {
    if (!path) return false;
    const fileName = path.split("/").pop();
    const extension = getFileExtension(path);

    if (!extension) {
        return EXTENSIONLESS_CONFIG_FILES.has(fileName) || IMPORTANT_FILES.has(fileName);
    }

    const supportedExtensions = new Set([
        "js",
        "jsx",
        "mjs",
        "cjs",
        "ts",
        "tsx",
        "py",
        "pyw",
        "java",
        "cpp",
        "cc",
        "c",
        "h",
        "hpp",
        "cs",
        "go",
        "rs",
        "php",
        "rb",
        "swift",
        "kt",
        "kts",
        "html",
        "htm",
        "css",
        "scss",
        "sass",
        "less",
        "vue",
        "svelte",
        "astro",
        "sql",
        "json",
        "jsonc",
        "yaml",
        "yml",
        "toml",
        "ini",
        "cfg",
        "conf",
        "xml",
        "svg",
        "sh",
        "bash",
        "env",
        "txt",
        "graphql",
        "gql",
        "prisma",
        "md"
    ]);

    return supportedExtensions.has(extension);
}

/**
 * Decode a Base64-encoded string (stripping GitHub's 60-char line wraps) to UTF-8.
 */
export function decodeBase64Content(base64Content) {
    if (base64Content === null || base64Content === undefined) {
        return null;
    }
    if (base64Content === "") {
        return "";
    }

    const normalized = String(base64Content).replace(/\s+/g, "");
    if (!normalized) {
        return "";
    }

    return Buffer.from(normalized, "base64").toString("utf-8");
}

/**
 * Decode content from a GitHub file/blob payload into a UTF-8 string.
 * Returns null if content is missing and the file is non-empty, or if binary.
 */
export function decodeGitHubFileContent(fileData) {
    if (!fileData) {
        return null;
    }

    if (fileData.content === null || fileData.content === undefined) {
        return fileData.size === 0 ? "" : null;
    }

    if (fileData.encoding === "base64") {
        const cleaned = String(fileData.content).replace(/\s+/g, "");
        if (!cleaned) {
            return "";
        }
        const buffer = Buffer.from(cleaned, "base64");
        // Check first 8KB for null bytes to detect binary content
        const sample = buffer.subarray(0, 8192);
        if (sample.includes(0)) {
            return null;
        }
        return buffer.toString("utf-8");
    }

    if (typeof fileData.content === "string") {
        return fileData.content;
    }

    return null;
}