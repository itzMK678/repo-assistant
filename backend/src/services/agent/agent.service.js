import crypto from "crypto";
import fs from "fs/promises";
import path from "path";

import {
    createAgentContext,
} from "./agent.context.js";

import {
    runAgentLoop,
} from "./agent.loop.js";

import {
    nebiusProvider,
} from "./providers/nebius.provider.js";

import {
    readWorkspaceFile,
} from "./workspace.service.js";

const MAX_SNAPSHOT_FILE_BYTES = 512 * 1024;
const MAX_ASSET_FILE_BYTES = 15 * 1024 * 1024;
const MAX_TOTAL_ASSETS_BYTES = 32 * 1024 * 1024;
const MAX_PREVIEW_TEXT_FILES = 200;
const SKIP_DIRS = new Set([".git", "node_modules", ".next", "dist", "build"]);

const IMAGE_MIME_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".avif": "image/avif",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".ogg": "video/ogg",
    ".mov": "video/quicktime",
};

const TEXT_EXTENSIONS = new Set([
    ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs",
    ".css", ".scss", ".sass", ".html", ".htm",
    ".json", ".md", ".svg",
]);

async function collectWorkspacePreviewBundle(rootDir) {
    const workspaceFiles = [];
    const workspaceAssets = [];
    let totalAssetBytes = 0;

    async function walk(currentDir) {
        let entries;
        try {
            entries = await fs.readdir(currentDir, { withFileTypes: true });
        } catch {
            return;
        }

        for (const entry of entries) {
            if (SKIP_DIRS.has(entry.name)) continue;

            const fullPath = path.join(currentDir, entry.name);
            if (entry.isDirectory()) {
                await walk(fullPath);
            } else if (entry.isFile()) {
                try {
                    const rel = path.relative(rootDir, fullPath).replaceAll("\\", "/");
                    const ext = path.extname(entry.name).toLowerCase();
                    const stat = await fs.stat(fullPath);

                    if (IMAGE_MIME_TYPES[ext]) {
                        if (
                            stat.size <= MAX_ASSET_FILE_BYTES &&
                            totalAssetBytes + stat.size <= MAX_TOTAL_ASSETS_BYTES
                        ) {
                            const buf = await fs.readFile(fullPath);
                            workspaceAssets.push({
                                path: rel,
                                mimeType: IMAGE_MIME_TYPES[ext],
                                dataUrl: `data:${IMAGE_MIME_TYPES[ext]};base64,${buf.toString("base64")}`,
                            });
                            totalAssetBytes += stat.size;
                        }
                    }

                    if (
                        TEXT_EXTENSIONS.has(ext) &&
                        stat.size <= MAX_SNAPSHOT_FILE_BYTES &&
                        workspaceFiles.length < MAX_PREVIEW_TEXT_FILES
                    ) {
                        const content = await fs.readFile(fullPath, "utf8");
                        workspaceFiles.push({ path: rel, content });
                    }
                } catch {
                    // Skip unreadable files
                }
            }
        }
    }

    await walk(rootDir);
    return { workspaceFiles, workspaceAssets };
}

async function snapshotWorkspaceFiles(rootDir) {
    const snapshots = new Map();

    async function walk(currentDir) {
        let entries;
        try {
            entries = await fs.readdir(currentDir, { withFileTypes: true });
        } catch {
            return;
        }

        for (const entry of entries) {
            if (SKIP_DIRS.has(entry.name)) continue;

            const fullPath = path.join(currentDir, entry.name);
            if (entry.isDirectory()) {
                await walk(fullPath);
            } else if (entry.isFile()) {
                try {
                    const stat = await fs.stat(fullPath);
                    if (stat.size <= MAX_SNAPSHOT_FILE_BYTES) {
                        const rel = path.relative(rootDir, fullPath).replaceAll("\\", "/");
                        const content = await fs.readFile(fullPath, "utf8");
                        snapshots.set(rel, content);
                    }
                } catch {
                    // Skip unreadable files
                }
            }
        }
    }

    await walk(rootDir);
    return snapshots;
}

function computeLineDiff(oldContent, newContent) {
    const oldLines = oldContent.split("\n");
    const newLines = newContent.split("\n");

    if (oldLines.length * newLines.length > 250000) {
        return [
            ...oldLines.map((text) => ({ type: "removed", text })),
            ...newLines.map((text) => ({ type: "added", text })),
        ];
    }

    const m = oldLines.length;
    const n = newLines.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));

    for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
            if (oldLines[i] === newLines[j]) {
                dp[i][j] = dp[i + 1][j + 1] + 1;
            } else {
                dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
            }
        }
    }

    const diff = [];
    let i = 0;
    let j = 0;

    while (i < m && j < n) {
        if (oldLines[i] === newLines[j]) {
            diff.push({ type: "context", text: oldLines[i] });
            i++;
            j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
            diff.push({ type: "removed", text: oldLines[i] });
            i++;
        } else {
            diff.push({ type: "added", text: newLines[j] });
            j++;
        }
    }

    while (i < m) {
        diff.push({ type: "removed", text: oldLines[i++] });
    }
    while (j < n) {
        diff.push({ type: "added", text: newLines[j++] });
    }

    return diff;
}

export async function runAgent({
    task,
    repository,
    workspacePath,
    model = nebiusProvider,
}) {
    if (!task?.trim()) {
        throw new Error(
            "Agent task is required"
        );
    }

    if (!workspacePath) {
        throw new Error(
            "workspacePath is required"
        );
    }

    const sessionId =
        crypto.randomUUID();

    const context =
        createAgentContext({
            sessionId,
            task,
            repository,
        });

    context.workspacePath =
        workspacePath;

    const originalFiles =
        await snapshotWorkspaceFiles(workspacePath);

    const result =
        await runAgentLoop({
            context,
            model,
        });

    const changedFiles = Array.from(context.filesChanged);
    const filesWithContent = [];

    for (const filePath of changedFiles) {
        const normalizedPath = filePath.replaceAll("\\", "/");
        const originalContent = originalFiles.get(normalizedPath);

        try {
            const content = await readWorkspaceFile({
                workspacePath,
                filePath,
            });

            const isAdded = originalContent === undefined;
            const lines = isAdded
                ? (content || "").split("\n").map((text) => ({ type: "added", text }))
                : computeLineDiff(originalContent, content || "");

            filesWithContent.push({
                path: filePath,
                content,
                status: isAdded ? "added" : "modified",
                lines,
            });
        } catch {
            const lines = originalContent !== undefined
                ? originalContent.split("\n").map((text) => ({ type: "removed", text }))
                : [{ type: "removed", text: `[File ${filePath} deleted]` }];

            filesWithContent.push({
                path: filePath,
                content: "",
                status: "deleted",
                lines,
            });
        }
    }

    const { workspaceFiles, workspaceAssets } =
        await collectWorkspacePreviewBundle(workspacePath);

    return {
        sessionId,
        success:
            result.success,
        result,
        changedFiles,
        files: filesWithContent,
        workspaceFiles,
        workspaceAssets,
        toolResults:
            context.toolResults,
        workspacePath,
    };
}