"use client";

import { useState } from "react";

import {
    analyzeRepository,
    getRepositoryFiles,
    readRepositoryFile,
    getRepositoryAssets
} from "../lib/api";
import CodePreviewPanel from "./preview/CodePreviewPanel";
import { detectProjectEntry } from "../lib/previewCompiler";

const PREVIEW_FETCH_EXT = /\.(jsx|tsx|js|ts|mjs|css|html|htm|json)$/i;
const MAX_PREVIEW_FILES = 60;

export default function RepositoryAnalyzer({
    owner,
    repo
}) {
    const [analysis, setAnalysis] = useState(null);
    const [files, setFiles] = useState([]);

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const [selectedFile, setSelectedFile] = useState(null);
    const [fileLoading, setFileLoading] = useState(false);

    const [previewLoading, setPreviewLoading] = useState(false);
    const [showProjectPreview, setShowProjectPreview] = useState(false);
    const [previewFiles, setPreviewFiles] = useState([]);
    const [previewAssets, setPreviewAssets] = useState([]);
    const [activeRoute, setActiveRoute] = useState("/");

    async function handlePreviewProject() {
        if (showProjectPreview) {
            setShowProjectPreview(false);
            return;
        }

        try {
            setPreviewLoading(true);
            setError("");

            let repoFiles = files;
            if (!repoFiles || repoFiles.length === 0) {
                const fileResult = await getRepositoryFiles(owner, repo);
                repoFiles = fileResult.data || [];
                setFiles(repoFiles);
            }

            const candidates = repoFiles
                .filter((f) => f?.path && PREVIEW_FETCH_EXT.test(f.path))
                .slice(0, MAX_PREVIEW_FILES);

            const [loaded, assetsResult] = await Promise.all([
                Promise.all(
                    candidates.map(async (f) => {
                        try {
                            const res = await readRepositoryFile(owner, repo, f.path);
                            return {
                                path: f.path,
                                content: res?.data?.content ?? "",
                            };
                        } catch {
                            return null;
                        }
                    })
                ),
                getRepositoryAssets(owner, repo).catch((err) => {
                    const msg = err?.message || "Failed to fetch repository image assets.";
                    console.warn("[PREVIEW-ASSETS] Failed to fetch repo assets:", msg);
                    setError(`Preview loaded, but image assets could not be fetched: ${msg}`);
                    return { data: [] };
                }),
            ]);

            const validFiles = loaded.filter(Boolean);
            const loadedAssets = Array.isArray(assetsResult?.data) ? assetsResult.data : [];
            console.log(
                `[PREVIEW-ASSETS] RepositoryAnalyzer loaded ${validFiles.length} file(s) and ${loadedAssets.length} image asset(s):`,
                loadedAssets.map((a) => a.path)
            );
            const entry = detectProjectEntry(validFiles);
            setPreviewFiles(validFiles);
            setPreviewAssets(loadedAssets);
            setActiveRoute(entry.routes?.[0]?.route || "/");
            setShowProjectPreview(true);
        } catch (err) {
            setError(err.message || "Failed to load project preview.");
        } finally {
            setPreviewLoading(false);
        }
    }

    async function handleSelectFile(filePath) {
        try {
            setFileLoading(true);
            setError("");
            const result = await readRepositoryFile(owner, repo, filePath);
            setSelectedFile({
                path: filePath,
                content: result?.data?.content ?? "",
            });
        } catch (err) {
            setError(err.message || "Failed to load file content.");
        } finally {
            setFileLoading(false);
        }
    }

    async function handleAnalyze() {
        try {
            setLoading(true);
            setError("");

            const result = await analyzeRepository(
                owner,
                repo
            );

            setAnalysis(result.data);

            const fileResult = await getRepositoryFiles(
                owner,
                repo
            );

            setFiles(fileResult.data);
        } catch (err) {
            setError(
                err.message ||
                "Failed to analyze repository."
            );
        } finally {
            setLoading(false);
        }
    }

    return (
        <section className="mt-8 rounded-xl border p-6">
            <div className="flex items-center justify-between">
                <div>
                    <h2 className="text-xl font-semibold">
                        Repository Analyzer
                    </h2>

                    <p className="mt-1 text-sm text-gray-500">
                        {owner}/{repo}
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        onClick={handlePreviewProject}
                        disabled={previewLoading}
                        className={`rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-50 transition ${
                            showProjectPreview
                                ? "bg-blue-700 hover:bg-blue-600"
                                : "bg-blue-600 hover:bg-blue-500"
                        }`}
                    >
                        {previewLoading
                            ? "Loading Preview..."
                            : showProjectPreview
                            ? "Hide Project Preview"
                            : "Preview Whole Project"}
                    </button>

                    <button
                        onClick={handleAnalyze}
                        disabled={loading}
                        className="rounded-lg bg-black px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                    >
                        {loading
                            ? "Analyzing..."
                            : "Analyze Repository"}
                    </button>
                </div>
            </div>

            {showProjectPreview && (
                <div className="mt-6 space-y-2 rounded-xl border border-blue-900/50 bg-slate-950 p-4">
                    <div className="flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-white">
                            Whole Project Preview ({owner}/{repo})
                        </h3>
                        <button
                            type="button"
                            onClick={() => setShowProjectPreview(false)}
                            className="text-xs text-slate-400 hover:text-white"
                        >
                            Close
                        </button>
                    </div>
                    <CodePreviewPanel
                        key={`repo-site:${owner}/${repo}:${activeRoute}:${previewFiles.length}:${previewAssets.length}`}
                        initialCode=""
                        filePath=""
                        workspaceFiles={previewFiles}
                        workspaceAssets={previewAssets}
                        previewScope="site"
                        activeRoute={activeRoute}
                        onRouteChange={setActiveRoute}
                        defaultTab="preview"
                        minHeight={520}
                    />
                </div>
            )}

            {error && (
                <div className="mt-4 rounded-lg border border-red-300 p-3 text-red-600">
                    {error}
                </div>
            )}

            {analysis && (
                <div className="mt-6 space-y-6">

                    <div>
                        <h3 className="font-semibold">
                            Repository
                        </h3>

                        <p className="mt-2 text-sm">
                            Branch:{" "}
                            {analysis.repository.defaultBranch}
                        </p>

                        <p className="text-sm">
                            Language:{" "}
                            {analysis.repository.language ||
                                "Unknown"}
                        </p>
                    </div>


                    <div>
                        <h3 className="font-semibold">
                            Statistics
                        </h3>

                        <div className="mt-3 grid grid-cols-3 gap-4">
                            <div className="rounded-lg border p-4">
                                <p className="text-sm text-gray-500">
                                    Files
                                </p>

                                <p className="text-2xl font-bold">
                                    {analysis.statistics.totalFiles}
                                </p>
                            </div>

                            <div className="rounded-lg border p-4">
                                <p className="text-sm text-gray-500">
                                    Directories
                                </p>

                                <p className="text-2xl font-bold">
                                    {analysis.statistics.totalDirectories}
                                </p>
                            </div>

                            <div className="rounded-lg border p-4">
                                <p className="text-sm text-gray-500">
                                    Code Files
                                </p>

                                <p className="text-2xl font-bold">
                                    {analysis.statistics.totalCodeFiles}
                                </p>
                            </div>
                        </div>
                    </div>


                    <div>
                        <h3 className="font-semibold">
                            Important Files
                        </h3>

                        <ul className="mt-3 space-y-2">
                            {analysis.importantFiles.map(
                                (file) => (
                                    <li
                                        key={file.path}
                                        className="rounded-lg border p-3 text-sm"
                                    >
                                        {file.path}
                                    </li>
                                )
                            )}
                        </ul>
                    </div>


                    <div>
                        <h3 className="font-semibold">
                            Repository Files
                        </h3>
                        <p className="mt-1 text-xs text-gray-500">
                            Click any file to inspect its code.
                        </p>

                        <div className="mt-2 max-h-96 overflow-auto rounded-lg border">
                            {files.map((file) => {
                                const isActive = selectedFile?.path === file.path;
                                return (
                                    <button
                                        key={file.path}
                                        type="button"
                                        onClick={() => handleSelectFile(file.path)}
                                        className={`flex w-full items-center justify-between border-b p-3 text-left text-sm last:border-b-0 transition hover:bg-slate-900/40 ${
                                            isActive ? "bg-blue-950/30 text-blue-300" : ""
                                        }`}
                                    >
                                        <span className="font-mono text-xs">{file.path}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {fileLoading && (
                        <div className="rounded-lg border border-slate-800 bg-slate-950 p-4 text-sm text-slate-400">
                            Loading file...
                        </div>
                    )}

                    {selectedFile && !fileLoading && (
                        <div className="space-y-2">
                            <div className="flex items-center justify-between">
                                <h3 className="font-mono text-sm font-semibold">
                                    {selectedFile.path}
                                </h3>
                                <button
                                    type="button"
                                    onClick={() => setSelectedFile(null)}
                                    className="text-xs text-gray-400 hover:text-white"
                                >
                                    Close
                                </button>
                            </div>
                            <pre className="max-h-[420px] overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100">
                                {selectedFile.content}
                            </pre>
                        </div>
                    )}

                </div>
            )}
        </section>
    );
}