"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { buildPreviewDocument } from "@/lib/previewCompiler";

const VIEWPORT_WIDTHS = {
  full: "100%",
  tablet: "768px",
  mobile: "375px",
};

export default function ComponentPreview({
  code = "",
  filePath = "",
  allFiles = [],
  viewport = "full",
  tailwindMode = "auto",
  refreshKey = 0,
  minHeight = 420,
}) {
  const iframeRef = useRef(null);
  const [debouncedCode, setDebouncedCode] = useState(code);
  const [runtimeErrorState, setRuntimeErrorState] = useState(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedCode(code);
    }, 220);
    return () => clearTimeout(timer);
  }, [code]);

  const compiled = useMemo(() => {
    return buildPreviewDocument({
      code: debouncedCode,
      filePath,
      allFiles,
      tailwindMode,
    });
  }, [debouncedCode, filePath, allFiles, tailwindMode]);

  const previewKey = `${refreshKey}:${compiled.mode}:${compiled.html.length}:${compiled.html}`;

  useEffect(() => {
    function handleMessage(event) {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data;
      if (
        data &&
        typeof data === "object" &&
        data.type === "repoassistant-preview-error"
      ) {
        setRuntimeErrorState({
          forKey: previewKey,
          error: {
            title: data.title || "Runtime Error",
            message: data.message || "Failed to render component.",
            stack: data.stack || "",
          },
        });
      }
    }

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [previewKey]);

  const runtimeError =
    runtimeErrorState?.forKey === previewKey ? runtimeErrorState.error : null;
  const activeError = compiled.compileError || runtimeError;
  const frameWidth = VIEWPORT_WIDTHS[viewport] || "100%";

  return (
    <div
      className="relative w-full overflow-hidden bg-black"
      style={{ minHeight: `${minHeight}px` }}
    >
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
            key={`${refreshKey}-${compiled.mode}`}
            ref={iframeRef}
            title={
              filePath
                ? `Isolated preview of ${filePath}`
                : "Isolated component preview"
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
