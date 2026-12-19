"use client";

import { useId, useMemo, useState } from "react";
import ComponentPreview from "./ComponentPreview";
import {
  detectPreviewMode,
  detectProjectEntry,
} from "@/lib/previewCompiler";

export default function CodePreviewPanel({
  initialCode = "",
  code: controlledCode,
  onCodeChange,
  filePath = "",
  allFiles = [],
  workspaceFiles = [],
  workspaceAssets = [],
  previewScope = "component", // "site" | "component"
  activeRoute: controlledRoute,
  onRouteChange,
  diffNode = null,
  defaultTab = "code",
  minHeight = 440,
  readOnly = false,
}) {
  const [internalCode, setInternalCode] = useState(initialCode);
  const [internalRoute, setInternalRoute] = useState("/");
  const code = controlledCode !== undefined ? controlledCode : internalCode;
  const activeRoute =
    controlledRoute !== undefined ? controlledRoute : internalRoute;

  const availableTabs = diffNode
    ? [
        { id: "diff", label: "Diff" },
        { id: "code", label: "Code" },
        { id: "preview", label: "Preview" },
        { id: "split", label: "Split" },
      ]
    : [
        { id: "code", label: "Code" },
        { id: "preview", label: "Preview" },
        { id: "split", label: "Split" },
      ];

  const [activeTab, setActiveTab] = useState(defaultTab);
  const [viewport, setViewport] = useState("full");
  const [tailwindMode, setTailwindMode] = useState("auto");
  const [refreshKey, setRefreshKey] = useState(0);
  const tabIdPrefix = useId();

  const filesForSite = workspaceFiles.length > 0 ? workspaceFiles : allFiles;
  const projectInfo = useMemo(
    () =>
      previewScope === "site" ? detectProjectEntry(filesForSite) : null,
    [previewScope, filesForSite]
  );

  const detectedMode =
    previewScope === "site" && projectInfo
      ? projectInfo.frameworkLabel
      : detectPreviewMode(code, filePath) === "html"
      ? "HTML/CSS"
      : "React/JSX";

  function updateCode(next) {
    if (onCodeChange) {
      onCodeChange(next);
    } else {
      setInternalCode(next);
    }
  }

  function handleRouteSelect(nextRoute) {
    if (onRouteChange) {
      onRouteChange(nextRoute);
    } else {
      setInternalRoute(nextRoute);
    }
  }

  function handleTabKeyDown(e, index) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const dir = e.key === "ArrowRight" ? 1 : -1;
    const nextIdx =
      (index + dir + availableTabs.length) % availableTabs.length;
    setActiveTab(availableTabs[nextIdx].id);
  }

  const showPreviewControls = activeTab === "preview" || activeTab === "split";
  const routes = projectInfo?.routes || [];

  return (
    <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
      {/* Toolbar with tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-3 py-2">
        <div
          role="tablist"
          aria-label="Preview view modes"
          className="flex items-center gap-1 rounded-lg bg-slate-950 p-1"
        >
          {availableTabs.map((tab, index) => {
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`${tabIdPrefix}-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={isSelected}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, index)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                  isSelected
                    ? "bg-blue-600 text-white shadow-sm"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded bg-slate-800 px-2 py-1 font-mono text-[11px] text-slate-300">
            {detectedMode}
          </span>

          {showPreviewControls && routes.length > 1 && (
            <select
              aria-label="Preview route"
              value={activeRoute}
              onChange={(e) => handleRouteSelect(e.target.value)}
              className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 font-mono text-[11px] text-blue-300 outline-none focus:border-blue-500"
            >
              {routes.map((r) => (
                <option key={r.route} value={r.route}>
                  {r.route}
                </option>
              ))}
            </select>
          )}

          {showPreviewControls && (
            <>
              <div
                className="flex items-center rounded-lg border border-slate-800 bg-slate-950 p-0.5"
                role="group"
                aria-label="Preview viewport size"
              >
                {[
                  { id: "full", label: "Desktop" },
                  { id: "tablet", label: "Tablet" },
                  { id: "mobile", label: "Mobile" },
                ].map((vp) => (
                  <button
                    key={vp.id}
                    type="button"
                    onClick={() => setViewport(vp.id)}
                    className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                      viewport === vp.id
                        ? "bg-slate-800 text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {vp.label}
                  </button>
                ))}
              </div>

              <select
                aria-label="Tailwind CSS mode"
                value={tailwindMode}
                onChange={(e) => setTailwindMode(e.target.value)}
                className="rounded-lg border border-slate-800 bg-slate-950 px-2 py-1 text-[11px] text-slate-300 outline-none focus:border-blue-500"
              >
                <option value="auto">Tailwind: Auto</option>
                <option value="on">Tailwind: On</option>
                <option value="off">Tailwind: Off</option>
              </select>

              <button
                type="button"
                onClick={() => setRefreshKey((k) => k + 1)}
                title="Reload preview"
                className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:border-slate-700 hover:text-white"
              >
                ↻ Refresh
              </button>
            </>
          )}
        </div>
      </div>

      {/* Panels */}
      {activeTab === "diff" && diffNode && (
        <div
          role="tabpanel"
          aria-labelledby={`${tabIdPrefix}-tab-diff`}
          className="bg-black p-4"
        >
          {diffNode}
        </div>
      )}

      {activeTab === "code" && (
        <div
          role="tabpanel"
          aria-labelledby={`${tabIdPrefix}-tab-code`}
          className="bg-slate-950"
        >
          <textarea
            aria-label="Source code"
            value={code}
            readOnly={readOnly}
            onChange={(e) => updateCode(e.target.value)}
            spellCheck={false}
            style={{ minHeight: `${minHeight}px` }}
            className="block w-full resize-y bg-slate-950 p-4 font-mono text-sm leading-relaxed text-slate-100 outline-none"
          />
        </div>
      )}

      {activeTab === "preview" && (
        <div
          role="tabpanel"
          aria-labelledby={`${tabIdPrefix}-tab-preview`}
          className="bg-black"
        >
          <ComponentPreview
            code={code}
            filePath={filePath}
            allFiles={allFiles}
            workspaceFiles={workspaceFiles}
            workspaceAssets={workspaceAssets}
            previewScope={previewScope}
            activeRoute={activeRoute}
            onRouteChange={handleRouteSelect}
            viewport={viewport}
            tailwindMode={tailwindMode}
            refreshKey={refreshKey}
            minHeight={minHeight}
          />
        </div>
      )}

      {activeTab === "split" && (
        <div
          role="tabpanel"
          aria-labelledby={`${tabIdPrefix}-tab-split`}
          className="grid grid-cols-1 divide-y divide-slate-800 lg:grid-cols-2 lg:divide-x lg:divide-y-0"
        >
          <div className="bg-slate-950">
            <textarea
              aria-label="Source code"
              value={code}
              readOnly={readOnly}
              onChange={(e) => updateCode(e.target.value)}
              spellCheck={false}
              style={{ minHeight: `${minHeight}px` }}
              className="block h-full w-full resize-y bg-slate-950 p-4 font-mono text-sm leading-relaxed text-slate-100 outline-none"
            />
          </div>
          <div className="bg-black">
            <ComponentPreview
              code={code}
              filePath={filePath}
              allFiles={allFiles}
              workspaceFiles={workspaceFiles}
              workspaceAssets={workspaceAssets}
              previewScope={previewScope}
              activeRoute={activeRoute}
              onRouteChange={handleRouteSelect}
              viewport={viewport}
              tailwindMode={tailwindMode}
              refreshKey={refreshKey}
              minHeight={minHeight}
            />
          </div>
        </div>
      )}
    </div>
  );
}
