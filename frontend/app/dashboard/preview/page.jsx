"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import CodePreviewPanel from "@/components/preview/CodePreviewPanel";
import { isPreviewableFile } from "@/lib/previewCompiler";
import { getPreviewAssets } from "@/lib/api";

const EMPTY_SUBSCRIBE = () => () => {};

function readStoredActiveTask() {
  try {
    return localStorage.getItem("repoassistant_active_task") || "";
  } catch {
    return "";
  }
}

const STARTER_TEMPLATES = [
  {
    id: "navbar",
    label: "Navbar (React)",
    filePath: "Navbar.jsx",
    code: `import { useState } from "react";

export default function Navbar() {
  const [open, setOpen] = useState(false);

  return (
    <nav className="w-full border-b border-zinc-800 bg-zinc-950/90 px-6 py-4 text-white backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between">
        <a href="#" className="flex items-center gap-2 text-lg font-bold tracking-tight">
          <span className="inline-block h-3 w-3 rounded-full bg-blue-500" />
          <span>AcmeUI</span>
        </a>

        <div className="hidden items-center gap-8 text-sm text-zinc-300 md:flex">
          <a href="#features" className="hover:text-white transition">Features</a>
          <a href="#pricing" className="hover:text-white transition">Pricing</a>
          <a href="#docs" className="hover:text-white transition">Doloc</a>
        </div>

        <div className="hidden items-center gap-3 md:flex">
          <button className="rounded-lg px-4 py-2 text-sm text-zinc-300 hover:text-white">
            Sign in
          </button>
          <button className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 transition">
            Get Started
          </button>
        </div>

        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="rounded-lg border border-zinc-800 px-3 py-1.5 text-xs text-zinc-300 md:hidden"
        >
          {open ? "Close" : "Menu"}
        </button>
      </div>

      {open && (
        <div className="mt-4 flex flex-col gap-3 border-t border-zinc-800 pt-4 text-sm text-zinc-300 md:hidden">
          <a href="#features" className="hover:text-white">Features</a>
          <a href="#pricing" className="hover:text-white">Pricing</a>
          <a href="#docs" className="hover:text-white">Docs</a>
          <button className="mt-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white">
            Get Started
          </button>
        </div>
      )}
    </nav>
  );
}`,
  },
  {
    id: "card",
    label: "Feature Card (React)",
    filePath: "FeatureCard.jsx",
    code: `export default function FeatureCard() {
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-950 p-6 text-white shadow-2xl">
        <span className="inline-flex items-center rounded-full bg-emerald-950/80 border border-emerald-800/60 px-3 py-1 text-xs font-medium text-emerald-300">
          New Release
        </span>
        <h2 className="mt-4 text-xl font-bold tracking-tight">
          Isolated Sandbox
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-zinc-400">
          Preview any generated UI component independently with zero CSS leakage and instant live updates.
        </p>
        <div className="mt-6 flex items-center justify-between border-t border-zinc-800 pt-4">
          <span className="text-xs text-zinc-500">v2.4.0</span>
          <button className="rounded-lg bg-white px-4 py-2 text-xs font-semibold text-black hover:bg-zinc-200 transition">
            Explore →
          </button>
        </div>
      </div>
    </div>
  );
}`,
  },
  {
    id: "html-hero",
    label: "Hero Section (HTML/CSS)",
    filePath: "hero.html",
    code: `<style>
  .hero-wrap {
    font-family: system-ui, -apple-system, sans-serif;
    padding: 5rem 1.5rem;
    text-align: center;
    color: #f4f4f5;
  }
  .hero-badge {
    display: inline-block;
    padding: 0.35rem 0.9rem;
    border-radius: 9999px;
    border: 1px solid #27272a;
    background: #18181b;
    color: #60a5fa;
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .hero-title {
    margin: 1.5rem auto 0;
    max-width: 42rem;
    font-size: clamp(2rem, 5vw, 3.5rem);
    line-height: 1.1;
    font-weight: 800;
  }
  .hero-sub {
    margin: 1.25rem auto 0;
    max-width: 34rem;
    color: #a1a1aa;
    font-size: 1.05rem;
    line-height: 1.6;
  }
  .hero-actions {
    margin-top: 2rem;
    display: flex;
    justify-content: center;
    gap: 0.875rem;
    flex-wrap: wrap;
  }
  .btn-primary {
    background: #2563eb;
    color: #ffffff;
    border: none;
    padding: 0.75rem 1.5rem;
    border-radius: 0.625rem;
    font-weight: 600;
    cursor: pointer;
  }
  .btn-secondary {
    background: transparent;
    color: #e4e4e7;
    border: 1px solid #3f3f46;
    padding: 0.75rem 1.5rem;
    border-radius: 0.625rem;
    font-weight: 600;
    cursor: pointer;
  }
</style>

<section class="hero-wrap">
  <span class="hero-badge">HTML + CSS Component</span>
  <h1 class="hero-title">Build and preview components in complete isolation.</h1>
  <p class="hero-sub">
    Render standalone HTML, CSS, or React components on a pure black canvas without loading the full app.
  </p>
  <div class="hero-actions">
    <button class="btn-primary">Start Building</button>
    <button class="btn-secondary">Learn More</button>
  </div>
</section>`,
  },
];

export default function ComponentPreviewPage() {
  const [code, setCode] = useState(STARTER_TEMPLATES[0].code);
  const [filePath, setFilePath] = useState(STARTER_TEMPLATES[0].filePath);

  const storedTaskRaw = useSyncExternalStore(
    EMPTY_SUBSCRIBE,
    readStoredActiveTask,
    () => ""
  );

  const parsedTask = useMemo(() => {
    if (!storedTaskRaw) {
      return { sessionId: "", agentFiles: [], workspaceFiles: [] };
    }
    try {
      const parsed = JSON.parse(storedTaskRaw);
      const result = parsed?.result || {};
      const agentFiles = (result.files || []).filter(
        (f) =>
          f.status !== "deleted" &&
          typeof f.content === "string" &&
          isPreviewableFile(f.path)
      );
      const workspaceFiles =
        Array.isArray(result.workspaceFiles) && result.workspaceFiles.length > 0
          ? result.workspaceFiles
          : agentFiles;
      return {
        sessionId: result.sessionId || "",
        agentFiles,
        workspaceFiles,
      };
    } catch {
      return { sessionId: "", agentFiles: [], workspaceFiles: [] };
    }
  }, [storedTaskRaw]);

  const { sessionId, agentFiles, workspaceFiles } = parsedTask;

  const [assetState, setAssetState] = useState({
    forSessionId: "",
    assets: [],
  });

  useEffect(() => {
    if (!sessionId) return;

    let cancelled = false;
    console.log(`[PREVIEW-ASSETS] Stage 4 (ComponentPreviewPage): fetching for sessionId=${sessionId}`);
    getPreviewAssets(sessionId)
      .then((res) => {
        if (!cancelled && res?.success && Array.isArray(res?.data?.assets)) {
          console.log(
            `[PREVIEW-ASSETS] Stage 4b (ComponentPreviewPage): loaded ${res.data.assets.length} asset(s)`,
            res.data.assets.map((a) => a.path)
          );
          setAssetState({ forSessionId: sessionId, assets: res.data.assets });
        }
      })
      .catch((err) => {
        console.warn(
          `[PREVIEW-ASSETS] Stage 4b (ComponentPreviewPage): fetch failed for sessionId=${sessionId}`,
          err?.message || err
        );
        if (!cancelled) {
          setAssetState({ forSessionId: sessionId, assets: [] });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const workspaceAssets =
    assetState.forSessionId === sessionId ? assetState.assets : [];

  return (
    <main className="min-h-screen bg-slate-950 p-6 text-white md:p-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <Link
              href="/dashboard"
              className="text-sm text-slate-400 hover:text-white"
            >
              ← Back to Dashboard
            </Link>
            <h1 className="mt-2 text-2xl font-bold">
              Live Component Preview Studio
            </h1>
            <p className="mt-1 text-sm text-slate-400">
              Edit or paste any React/JSX or HTML/CSS component and preview it
              in an isolated sandbox on a pure black (#000000) canvas.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {STARTER_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => {
                  setFilePath(tpl.filePath);
                  setCode(tpl.code);
                }}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                  filePath === tpl.filePath
                    ? "border-blue-500 bg-blue-950/60 text-blue-300"
                    : "border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700 hover:text-white"
                }`}
              >
                {tpl.label}
              </button>
            ))}
          </div>
        </div>

        {agentFiles.length > 0 && (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Generated Components from Latest Agent Task
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {agentFiles.map((file) => (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => {
                    setFilePath(file.path);
                    setCode(file.content);
                  }}
                  className={`rounded-lg border px-3 py-1.5 font-mono text-xs transition ${
                    filePath === file.path
                      ? "border-blue-500 bg-blue-950/60 text-blue-300"
                      : "border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white"
                  }`}
                >
                  {file.path}
                </button>
              ))}
            </div>
          </div>
        )}

        <CodePreviewPanel
          code={code}
          onCodeChange={setCode}
          filePath={filePath}
          allFiles={agentFiles}
          workspaceFiles={workspaceFiles}
          workspaceAssets={workspaceAssets}
          defaultTab="split"
          minHeight={540}
        />
      </div>
    </main>
  );
}


