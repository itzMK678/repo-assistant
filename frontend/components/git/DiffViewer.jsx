"use client";

import CodePreviewPanel from "@/components/preview/CodePreviewPanel";
import { isPreviewableFile } from "@/lib/previewCompiler";

function groupDiffSegments(lines = []) {
  const segments = [];

  for (const line of lines) {
    const isChange = line.type === "added" || line.type === "removed";
    const last = segments[segments.length - 1];

    if (isChange) {
      if (last && last.kind === "change") {
        last.lines.push(line);
      } else {
        segments.push({ kind: "change", lines: [line] });
      }
    } else {
      if (last && last.kind === "unchanged") {
        last.count += 1;
      } else {
        segments.push({ kind: "unchanged", count: 1 });
      }
    }
  }

  return segments;
}

function ChangedCodeBlock({ filePath, segmentIndex, lines }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 font-mono text-sm shadow-sm">
      {lines.map((line, index) => (
        <div
          key={`${filePath}-${segmentIndex}-${index}`}
          className={`flex px-3 py-1 ${
            line.type === "added"
              ? "bg-green-950/60 text-green-300"
              : "bg-red-950/60 text-red-300"
          }`}
        >
          <span className="mr-3 select-none font-bold">
            {line.type === "added" ? "+" : "-"}
          </span>
          <span className="whitespace-pre">{line.text}</span>
        </div>
      ))}
    </div>
  );
}

function DiffSegments({ filePath, segments }) {
  return (
    <div className="space-y-2">
      {segments.map((segment, index) =>
        segment.kind === "change" ? (
          <ChangedCodeBlock
            key={`${filePath}-seg-${index}`}
            filePath={filePath}
            segmentIndex={index}
            lines={segment.lines}
          />
        ) : (
          <div
            key={`${filePath}-seg-${index}`}
            aria-label={`${segment.count} unchanged lines`}
            className="h-6 w-full bg-black"
          />
        )
      )}
    </div>
  );
}

export default function DiffViewer({ files = [] }) {
  if (!files || files.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-black p-6">
        <h2 className="font-semibold text-white">Proposed Changes</h2>
        <p className="mt-3 text-sm text-slate-400">
          No diff is available yet. Run an agent task to prepare changes.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {files.map((file) => {
        const segments = groupDiffSegments(file.lines || []);
        const canPreview =
          file.status !== "deleted" &&
          typeof file.content === "string" &&
          isPreviewableFile(file.path);

        const diffContent = (
          <DiffSegments filePath={file.path} segments={segments} />
        );

        return (
          <section
            key={file.path}
            className="overflow-hidden rounded-xl border border-slate-800 bg-black"
          >
            <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-4 py-3 font-mono text-sm text-white">
              <span>{file.path}</span>
              <div className="flex items-center gap-2">
                {canPreview && (
                  <span className="rounded bg-blue-950/70 border border-blue-800/60 px-2 py-0.5 text-[11px] font-sans text-blue-300">
                    Previewable
                  </span>
                )}
                {file.status && (
                  <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-300">
                    {file.status}
                  </span>
                )}
              </div>
            </div>

            {canPreview ? (
              <CodePreviewPanel
                initialCode={file.content}
                filePath={file.path}
                allFiles={files}
                diffNode={diffContent}
                defaultTab="diff"
                minHeight={360}
              />
            ) : (
              <div className="bg-black p-4">{diffContent}</div>
            )}
          </section>
        );
      })}
    </div>
  );
}
