"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildPreviewDocument,
  buildSitePreviewDocument,
} from "@/lib/previewCompiler";

const VIEWPORT_WIDTHS = {
  full: "100%",
  tablet: "768px",
  mobile: "375px",
};

export default function ComponentPreview({
  code = "",
  filePath = "",
  allFiles = [],
  workspaceFiles = [],
  workspaceAssets = [],
  previewScope = "component", // "site" | "component"
  activeRoute = "/",
  onRouteChange,
  viewport = "full",
  tailwindMode = "auto",
  refreshKey = 0,
  minHeight = 420,
}) {
  const iframeRef = useRef(null);
  const [debouncedCode, setDebouncedCode] = useState(code);
  const [runtimeErrorState, setRuntimeErrorState] = useState(null);
  const [runtimeMissingState, setRuntimeMissingState] = useState({
    forKey: "",
    items: [],
  });

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedCode(code);
    }, 220);
    return () => clearTimeout(timer);
  }, [code]);

  const compiled = useMemo(() => {
    const filesForSite = workspaceFiles.length > 0 ? workspaceFiles : allFiles;
    if (previewScope === "site" && filesForSite.length > 0) {
      return buildSitePreviewDocument({
        workspaceFiles: filesForSite,
        workspaceAssets,
        activeRoute,
        tailwindMode,
      });
    }
    return buildPreviewDocument({
      code: debouncedCode,
      filePath,
      allFiles: filesForSite,
      workspaceAssets,
      tailwindMode,
      activeRoute,
    });
  }, [
    previewScope,
    workspaceFiles,
    workspaceAssets,
    activeRoute,
    debouncedCode,
    filePath,
    allFiles,
    tailwindMode,
  ]);

  const previewKey = `${refreshKey}:${previewScope}:${activeRoute}:${compiled.mode}:${compiled.html.length}`;

  useEffect(() => {
    function handleMessage(event) {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data;
      if (!data || typeof data !== "object") return;

      if (data.type === "repoassistant-preview-error") {
        setRuntimeErrorState({
          forKey: previewKey,
          error: {
            title: data.title || "Runtime Error",
            message: data.message || "Failed to render preview.",
            stack: data.stack || "",
          },
        });
      } else if (data.type === "repoassistant-preview-missing-asset") {
        const src = String(data.src || "").trim();
        if (src) {
          setRuntimeMissingState((prev) => {
            const existing = prev.forKey === previewKey ? prev.items : [];
            if (existing.includes(src)) return prev;
            return { forKey: previewKey, items: [...existing, src] };
          });
        }
      } else if (data.type === "repoassistant-preview-navigate") {
        if (onRouteChange && typeof data.route === "string") {
          onRouteChange(data.route);
        }
      }
    }

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [previewKey, onRouteChange]);

  const runtimeError =
    runtimeErrorState?.forKey === previewKey ? runtimeErrorState.error : null;
  const activeError = compiled.compileError || runtimeError;

  useEffect(() => {
    console.log(
      `[PREVIEW-ASSETS] Stage 5 (ComponentPreview): scope=${previewScope} assetsReceived=${workspaceAssets.length} missingCompiled=${compiled.missingAssets?.length || 0}`
    );
  }, [previewScope, workspaceAssets.length, compiled.missingAssets]);

  const missingAssets = useMemo(() => {
    const set = new Set(compiled.missingAssets || []);
    if (runtimeMissingState.forKey === previewKey) {
      for (const item of runtimeMissingState.items) {
        set.add(item);
      }
    }
    return Array.from(set);
  }, [compiled.missingAssets, runtimeMissingState, previewKey]);

  const frameWidth = VIEWPORT_WIDTHS[viewport] || "100%";
console.log("Preview assets:", workspaceAssets.length);
console.log("Preview asset paths:", workspaceAssets.map(a => a.path));
  return (
    <div
      className="relative w-full overflow-hidden bg-black"
      style={{ minHeight: `${minHeight}px` }}
    >
      {missingAssets.length > 0 && !activeError && (
        <div
          role="status"
          className="border-b border-amber-800/70 bg-amber-950/60 px-4 py-2 text-xs text-amber-200"
        >
          <span className="font-semibold">Missing image asset(s):</span>{" "}
          <span className="font-mono">{missingAssets.join(", ")}</span>
        </div>
      )}

      {activeError ? (
        <div
          role="alert"
          className="flex min-h-[320px] w-full items-center justify-center bg-black p-6"
        >
          <div className="w-full max-w-2xl rounded-xl border border-red-800/80 bg-red-950/40 p-5 text-red-200 shadow-lg">
            <div className="flex items-center gap-2 text-sm font-semibold text-red-300">
              <span>✕</span>
              <span>{activeError.title || "Preview Error"}</span>
              {activeError.loc?.line != null && (
                <span className="ml-auto font-mono text-xs text-red-400">
                  Line {activeError.loc.line}
                  {activeError.loc.column != null
                    ? `:${activeError.loc.column}`
                    : ""}
                </span>
              )}
            </div>
            <pre className="mt-3 overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-black/70 p-3 font-mono text-xs text-red-200">
              {activeError.message}
            </pre>
            {activeError.stack && (
              <details className="mt-3 text-xs text-red-400">
                <summary className="cursor-pointer select-none hover:text-red-300">
                  Stack trace
                </summary>
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-black/70 p-2 font-mono text-[11px] text-red-300/90">
                  {activeError.stack}
                </pre>
              </details>
            )}
          </div>
        </div>
      ) : (
        <div className="flex w-full justify-center bg-black">
          <iframe
            key={previewKey}
            ref={iframeRef}
            title={
              previewScope === "site"
                ? `Full website preview (${activeRoute})`
                : filePath
                ? `Preview of ${filePath}`
                : "Component preview"
            }
            sandbox="allow-scripts"
            srcDoc={compiled.html}
            style={{
              width: frameWidth,
              minHeight: `${minHeight}px`,
              backgroundColor: "#000000",
              border: "none",
              display: "block",
            }}
          />
        </div>
      )}
    </div>
  );
}
