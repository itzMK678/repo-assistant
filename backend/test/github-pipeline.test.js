import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import {
    getGithubAccessToken,
    getRepositoryTree,
    getRepositoryFile,
    getRepositoryBlob,
    fetchRepositoryFilesContent,
} from "../src/services/github/github.service.js";
import {
    analyzeRepository,
    readRepositoryFile,
    detectProjectType,
} from "../src/services/repository/repository-analyzer.service.js";
import {
    isPotentialCodeFile,
    isImportantFile,
    decodeBase64Content,
    decodeGitHubFileContent,
} from "../src/utils/repository.utils.js";
import {
    redactSensitiveText,
    sanitizeErrorForLog,
} from "../src/utils/logger.js";
import { errorHandler } from "../src/middleware/error.middleware.js";
import { executeInSandbox } from "../src/services/sandbox/sandbox.service.js";

const SAMPLE_FILES = {
    "package.json": JSON.stringify(
        {
            name: "sample-app",
            version: "1.0.0",
            scripts: {
                test: "node test.js",
            },
        },
        null,
        2
    ),
    "tsconfig.json": '{"compilerOptions":{"target":"ES2022"}}',
    "src/index.js": 'const add = require("./math");\nconsole.log("SUM=" + add(2, 3));\n',
    "src/math.js": "module.exports = function add(a, b) { return a + b; };\n",
    "test.js": 'const assert = require("assert");\nconst add = require("./src/math");\nassert.strictEqual(add(2, 3), 5);\nconsole.log("NODE_TEST_OK");\n',
    "src/App.jsx": "export default function App() { return <h1>Hello</h1>; }\n",
    "src/types.ts": "export interface User { id: string; }\n",
    "src/Widget.tsx": "export const Widget = () => <div>Widget</div>;\n",
    "public/index.html": "<!doctype html><html><body><h1>Hi</h1></body></html>\n",
    "public/styles.css": "body { color: #111; }\n",
    "scripts/helper.py": "def greet(name):\n    return f'Hello, {name}'\nprint(greet('RepoAssistant'))\n",
    "requirements.txt": "pytest==8.0.0\n",
    "Dockerfile": "FROM node:22-bookworm\n",
    "empty.txt": "",
};

function toGitHubBase64(text) {
    const b64 = Buffer.from(text, "utf8").toString("base64");
    return b64.match(/.{1,60}/g)?.join("\n") || "";
}

function createMockGitHubServer() {
    const blobsBySha = new Map();
    const treeItems = [];

    let idx = 0;
    for (const [filePath, content] of Object.entries(SAMPLE_FILES)) {
        idx += 1;
        const sha = `sha_${idx}_${Buffer.from(filePath).toString("hex").slice(0, 12)}`;
        blobsBySha.set(sha, {
            sha,
            size: Buffer.byteLength(content, "utf8"),
            encoding: "base64",
            content: toGitHubBase64(content),
        });
        treeItems.push({
            path: filePath,
            mode: "100644",
            type: "blob",
            sha,
            size: Buffer.byteLength(content, "utf8"),
        });
    }

    // Add a binary asset that should be skipped by source fetching
    treeItems.push({
        path: "assets/logo.png",
        mode: "100644",
        type: "blob",
        sha: "sha_binary_png",
        size: 128,
    });

    const server = http.createServer((req, res) => {
        const auth = req.headers.authorization || "";
        if (auth !== "Bearer valid_test_token") {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ message: "Bad credentials" }));
            return;
        }

        const url = new URL(req.url, "http://127.0.0.1");
        const pathname = url.pathname;

        // Empty repo
        if (pathname === "/repos/octocat/empty-repo") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    id: 999,
                    name: "empty-repo",
                    full_name: "octocat/empty-repo",
                    owner: { login: "octocat" },
                    default_branch: "main",
                    private: false,
                    language: null,
                    description: "Empty test repo",
                })
            );
            return;
        }

        if (pathname === "/repos/octocat/empty-repo/git/trees/main") {
            res.writeHead(409, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ message: "Git Repository is empty." }));
            return;
        }

        // Sample repo
        if (pathname === "/repos/octocat/sample-repo") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    id: 101,
                    name: "sample-repo",
                    full_name: "octocat/sample-repo",
                    owner: { login: "octocat" },
                    default_branch: "main",
                    private: false,
                    language: "JavaScript",
                    description: "Sample repo",
                })
            );
            return;
        }

        if (pathname === "/repos/octocat/sample-repo/git/trees/main") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    sha: "root_tree_sha",
                    tree: treeItems,
                    truncated: false,
                })
            );
            return;
        }

        if (pathname.startsWith("/repos/octocat/sample-repo/git/blobs/")) {
            const sha = decodeURIComponent(pathname.split("/").pop());
            const blob = blobsBySha.get(sha);
            if (!blob) {
                res.writeHead(404, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ message: "Not Found" }));
                return;
            }
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(blob));
            return;
        }

        if (pathname.startsWith("/repos/octocat/sample-repo/contents/")) {
            const filePath = decodeURIComponent(
                pathname.replace("/repos/octocat/sample-repo/contents/", "")
            );
            if (!(filePath in SAMPLE_FILES)) {
                res.writeHead(404, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ message: "Not Found" }));
                return;
            }
            const content = SAMPLE_FILES[filePath];
            const item = treeItems.find((t) => t.path === filePath);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
                JSON.stringify({
                    type: "file",
                    name: filePath.split("/").pop(),
                    path: filePath,
                    sha: item.sha,
                    size: Buffer.byteLength(content, "utf8"),
                    encoding: "base64",
                    content: toGitHubBase64(content),
                })
            );
            return;
        }

        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: "Not Found" }));
    });

    return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            resolve({
                server,
                baseUrl: `http://127.0.0.1:${addr.port}`,
            });
        });
    });
}

test("Supported file extensions and config files are recognized", () => {
    const expectedSupported = [
        "app.js",
        "Component.jsx",
        "types.ts",
        "Widget.tsx",
        "index.html",
        "styles.css",
        "main.py",
        "package.json",
        "tsconfig.json",
        "requirements.txt",
        "pyproject.toml",
        "Dockerfile",
        "Makefile",
        ".gitignore",
        "vite.config.ts",
        "next.config.mjs",
    ];
    for (const file of expectedSupported) {
        assert.equal(isPotentialCodeFile(file), true, `Expected ${file} to be supported`);
    }
    assert.equal(isImportantFile("package.json"), true);
    assert.equal(isImportantFile("tsconfig.json"), true);
    assert.equal(isImportantFile("requirements.txt"), true);
});

test("Base64 decoding handles line-wrapped GitHub content and empty files", () => {
    const original = "const x = 'hello world';\nconsole.log(x);\n";
    const wrapped = toGitHubBase64(original);
    assert.equal(decodeBase64Content(wrapped), original);
    assert.equal(
        decodeGitHubFileContent({ encoding: "base64", content: wrapped, size: original.length }),
        original
    );
    assert.equal(
        decodeGitHubFileContent({ encoding: "base64", content: "", size: 0 }),
        ""
    );
});

test("Sensitive tokens and Authorization headers are redacted from logs", () => {
    const raw = "Request failed with Authorization: Bearer gho_superSecretToken123456";
    const redacted = redactSensitiveText(raw);
    assert.ok(!redacted.includes("gho_superSecretToken123456"));
    assert.ok(redacted.includes("[REDACTED]"));

    const err = new Error("Bad credentials with Bearer gho_anotherSecretToken999");
    err.statusCode = 401;
    err.config = { headers: { Authorization: "Bearer gho_anotherSecretToken999" } };

    const sanitized = sanitizeErrorForLog(err);
    assert.equal(sanitized.statusCode, 401);
    assert.ok(!JSON.stringify(sanitized).includes("gho_anotherSecretToken999"));

    // Verify errorHandler never leaks token in JSON response
    let sentStatus = null;
    let sentBody = null;
    const mockRes = {
        set() {},
        status(code) {
            sentStatus = code;
            return this;
        },
        json(body) {
            sentBody = body;
        },
    };
    errorHandler(err, { method: "GET", originalUrl: "/api/test" }, mockRes, () => {});
    assert.equal(sentStatus, 401);
    assert.ok(!JSON.stringify(sentBody).includes("gho_anotherSecretToken999"));
});

test("GitHub fetching, 401/409 handling, analyzer, and Docker sandbox reconstruction", async (t) => {
    const { server, baseUrl } = await createMockGitHubServer();
    const prevApiUrl = process.env.GITHUB_API_URL;
    process.env.GITHUB_API_URL = baseUrl;

    try {
        await t.test("401 Bad credentials is handled cleanly without leaking token", async () => {
            await assert.rejects(
                () =>
                    analyzeRepository({
                        accessToken: "invalid_secret_token_xyz",
                        owner: "octocat",
                        repo: "sample-repo",
                    }),
                (err) => {
                    assert.equal(err.statusCode, 401);
                    assert.equal(err.code, "GITHUB_BAD_CREDENTIALS");
                    assert.ok(!err.message.includes("invalid_secret_token_xyz"));
                    assert.equal(err.config, undefined);
                    return true;
                }
            );
        });

        await t.test("Empty repository (GitHub 409) is handled gracefully", async () => {
            const tree = await getRepositoryTree({
                accessToken: "valid_test_token",
                owner: "octocat",
                repo: "empty-repo",
                branch: "main",
            });
            assert.equal(tree.empty, true);
            assert.deepEqual(tree.tree, []);

            const analysis = await analyzeRepository({
                accessToken: "valid_test_token",
                owner: "octocat",
                repo: "empty-repo",
            });
            assert.equal(analysis.repository.isEmpty, true);
            assert.equal(analysis.statistics.totalFiles, 0);
            assert.deepEqual(analysis.files, []);
            assert.deepEqual(analysis.sourceFiles, []);

            const pt = await detectProjectType({
                accessToken: "valid_test_token",
                owner: "octocat",
                repo: "empty-repo",
            });
            assert.equal(pt.projectType, "unknown");
            assert.equal(pt.isEmpty, true);
        });

        await t.test("Tree retrieval returns file paths and blob SHAs, and analyzer receives decoded source", async () => {
            const analysis = await analyzeRepository({
                accessToken: "valid_test_token",
                owner: "octocat",
                repo: "sample-repo",
            });

            assert.equal(analysis.repository.isEmpty, false);
            assert.ok(analysis.statistics.fetchedSourceFiles >= 10);
            assert.ok(analysis.files.every((f) => typeof f.path === "string" && typeof f.sha === "string"));

            const mathFile = analysis.sourceFiles.find((f) => f.path === "src/math.js");
            assert.ok(mathFile, "Expected src/math.js in sourceFiles");
            assert.equal(mathFile.content, SAMPLE_FILES["src/math.js"]);

            const pyFile = analysis.sourceFiles.find((f) => f.path === "scripts/helper.py");
            assert.ok(pyFile, "Expected scripts/helper.py in sourceFiles");
            assert.equal(pyFile.content, SAMPLE_FILES["scripts/helper.py"]);

            const emptyFile = await readRepositoryFile({
                accessToken: "valid_test_token",
                owner: "octocat",
                repo: "sample-repo",
                path: "empty.txt",
            });
            assert.equal(emptyFile.content, "");
        });

        await t.test("Fetched files reconstruct and run in Docker sandbox (Node & Python)", async () => {
            const analysis = await analyzeRepository({
                accessToken: "valid_test_token",
                owner: "octocat",
                repo: "sample-repo",
            });

            // Run Node test suite using npm test (verifies HOME=/tmp with ReadonlyRootfs)
            const nodeResult = await executeInSandbox({
                files: analysis.sourceFiles,
                command: "npm test",
            });
            assert.equal(nodeResult.success, true, `Node sandbox failed: ${nodeResult.stderr}`);
            assert.ok(nodeResult.stdout.includes("NODE_TEST_OK"));

            // Run Python script in sandbox
            const pyResult = await executeInSandbox({
                files: analysis.sourceFiles,
                command: "python3 scripts/helper.py",
            });
            assert.equal(pyResult.success, true, `Python sandbox failed: ${pyResult.stderr}`);
            assert.ok(pyResult.stdout.includes("Hello, RepoAssistant"));
        });
    } finally {
        if (prevApiUrl === undefined) {
            delete process.env.GITHUB_API_URL;
        } else {
            process.env.GITHUB_API_URL = prevApiUrl;
        }
        server.close();
    }
});
