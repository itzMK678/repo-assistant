import { transform } from "sucrase";

const PREVIEWABLE_EXTENSIONS = new Set([
  ".jsx",
  ".tsx",
  ".js",
  ".ts",
  ".html",
  ".htm",
]);

const SERVER_ONLY_MODULES = new Set([
  "next/headers",
  "next/server",
  "server-only",
  "fs",
  "fs/promises",
  "path",
  "os",
  "child_process",
  "net",
  "tls",
  "dgram",
  "pg",
  "mysql",
  "mysql2",
  "mongodb",
  "mongoose",
  "@prisma/client",
]);

export function isPreviewableFile(filePath = "") {
  const lower = filePath.toLowerCase();
  for (const ext of PREVIEWABLE_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

export function detectPreviewMode(code = "", filePath = "") {
  const lower = (filePath || "").toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    return "html";
  }
  if (lower.endsWith(".jsx") || lower.endsWith(".tsx")) {
    return "react";
  }

  const trimmed = code.trim();
  if (!trimmed) return "html";

  const hasReactSignals =
    /\bimport\s+[\s\S]*?\s+from\s+['"]react['"]/.test(trimmed) ||
    /\bexport\s+default\b/.test(trimmed) ||
    /\bexport\s+(function|const|class)\b/.test(trimmed) ||
    /\bclassName\s*=/.test(trimmed) ||
    /\buse(State|Effect|Ref|Memo|Callback|Context)\b/.test(trimmed) ||
    /\breturn\s*\(\s*</.test(trimmed);

  if (hasReactSignals || lower.endsWith(".js") || lower.endsWith(".ts")) {
    if (hasReactSignals || /<[A-Za-z][A-Za-z0-9]*[\s/>]/.test(trimmed)) {
      return "react";
    }
  }

  if (
    /^<!doctype\s+html/i.test(trimmed) ||
    /^<(html|head|body|style|div|nav|header|main|section|footer|article|aside|button|form|ul|table|h[1-6]|p|span|a)\b/i.test(
      trimmed
    ) ||
    /<style[\s>]/i.test(trimmed)
  ) {
    return "html";
  }

  return "react";
}

function collectPackageSpecifiers(code = "") {
  const specifiers = new Set();
  const importRegex =
    /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let match;
  while ((match = importRegex.exec(code)) !== null) {
    const spec = match[1];
    if (
      spec &&
      !spec.startsWith(".") &&
      !spec.startsWith("/") &&
      !spec.startsWith("http://") &&
      !spec.startsWith("https://")
    ) {
      specifiers.add(spec);
    }
  }
  return Array.from(specifiers);
}

export function detectPreviewLimitations(code = "") {
  const issues = [];

  if (/\bexport\s+default\s+async\s+function\b/.test(code)) {
    issues.push(
      "This looks like an async Next.js Server Component (`export default async function`). Async Server Components cannot render directly inside the isolated browser preview. Extract the visual UI into a synchronous client component to preview it."
    );
  }

  const imports = collectPackageSpecifiers(code);
  const blocked = imports.filter(
    (spec) => SERVER_ONLY_MODULES.has(spec) || spec.startsWith("node:")
  );
  if (blocked.length > 0) {
    issues.push(
      `This component imports server-only module(s): ${blocked.join(", ")}. Isolated browser previews cannot run server-only, filesystem, or database code.`
    );
  }

  return issues;
}

function detectNeedsTailwind(code = "") {
  return (
    /\bclass(Name)?\s*=\s*["'`][^"'`]*\b(flex|grid|bg-|text-|px-|py-|p-|mx-|my-|m-|rounded|border|shadow|gap-|items-|justify-|w-|h-|min-h-|max-w-|space-[xy]-|hover:|md:|lg:|sm:)/.test(
      code
    ) || /@import\s+["']tailwindcss["']/.test(code)
  );
}

function toDataModuleUrl(source) {
  const bytes = new TextEncoder().encode(source);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `data:text/javascript;base64,${btoa(binary)}`;
}

function resolveRelativeFile(basePath, importPath, allFiles = []) {
  if (!importPath.startsWith(".")) return null;

  const baseDir = basePath.includes("/")
    ? basePath.slice(0, basePath.lastIndexOf("/"))
    : "";
  const parts = (baseDir ? `${baseDir}/${importPath}` : importPath).split("/");
  const resolved = [];

  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }

  const target = resolved.join("/");
  const candidates = [
    target,
    `${target}.jsx`,
    `${target}.tsx`,
    `${target}.js`,
    `${target}.ts`,
    `${target}.css`,
    `${target}/index.jsx`,
    `${target}/index.tsx`,
    `${target}/index.js`,
    `${target}/index.ts`,
  ];

  for (const candidate of candidates) {
    const found = allFiles.find(
      (f) => f.path?.replaceAll("\\", "/") === candidate
    );
    if (found) return found;
  }

  return null;
}

function prepareReactSource(rawCode, filePath = "Component.jsx", allFiles = []) {
  let code = rawCode.replace(/^\s*['"]use (client|server)['"];?\s*/gm, "");
  const collectedCss = [];

  // Inline matching relative CSS imports, stripping Tailwind @import directives
  code = code.replace(
    /^\s*import\s+['"]([^'"]+\.(?:css|scss|sass))['"];?\s*$/gm,
    (_full, cssPath) => {
      const matched = resolveRelativeFile(filePath, cssPath, allFiles);
      if (matched?.content) {
        const cleanedCss = matched.content.replace(
          /@import\s+["']tailwindcss["']\s*;?/g,
          ""
        );
        collectedCss.push(cleanedCss);
      }
      return "";
    }
  );

  // If raw JSX snippet (starts with < and has no export/function/const)
  const trimmed = code.trim();
  const hasModuleOrComponentDecl =
    /\b(export|function|const|let|var|class|import)\b/.test(trimmed);

  if (!hasModuleOrComponentDecl && trimmed.startsWith("<")) {
    code = `export default function PreviewComponent() {\n  return (\n    <>\n${code}\n    </>\n  );\n}`;
  } else if (!/\bexport\s+(default|{)/.test(code)) {
    const namedExportMatch = code.match(
      /\bexport\s+(?:async\s+)?(?:function|const|class)\s+([A-Z][A-Za-z0-9_]*)/
    );
    const topLevelMatch = code.match(
      /\b(?:function|const|class)\s+([A-Z][A-Za-z0-9_]*)/
    );
    const candidate = namedExportMatch?.[1] || topLevelMatch?.[1];
    if (candidate && !namedExportMatch) {
      code = `${code}\nexport default ${candidate};`;
    }
  }

  // Ensure React is in scope for classic JSX runtime when not explicitly imported
  const hasReactImport = /\bimport\s+(?:React\b|\*\s+as\s+React\b)/.test(code);
  if (!hasReactImport) {
    code = `import * as __PreviewReactNS__ from "react";\nconst React = __PreviewReactNS__.default || __PreviewReactNS__;\n${code}`;
  }

  const transformed = transform(code, {
    transforms: ["jsx", "typescript"],
    jsxRuntime: "classic",
    production: true,
    filePath: filePath || "Component.jsx",
  });

  return {
    js: transformed.code,
    css: collectedCss.join("\n"),
  };
}

function buildErrorBridgeScript() {
  return `
<script>
window.process = window.process || { env: { NODE_ENV: "development" } };
(function() {
  function sendError(title, message, stack) {
    try {
      window.parent.postMessage({
        type: 'repoassistant-preview-error',
        title: String(title || 'Runtime Error'),
        message: String(message || 'An error occurred while rendering the component.'),
        stack: stack ? String(stack) : ''
      }, '*');
    } catch (_) {}
  }

  window.addEventListener('error', function(event) {
    var msg = event.message || (event.error && event.error.message) || 'Uncaught script error';
    var stack = event.error && event.error.stack ? event.error.stack : '';
    sendError('Runtime Error', msg, stack);
  });

  window.addEventListener('unhandledrejection', function(event) {
    var reason = event.reason;
    var msg = (reason && reason.message) ? reason.message : String(reason || 'Unhandled promise rejection');
    var stack = (reason && reason.stack) ? reason.stack : '';
    sendError('Async Runtime Error', msg, stack);
  });
})();
</script>`;
}

export function buildPreviewDocument({
  code = "",
  filePath = "",
  allFiles = [],
  tailwindMode = "auto", // "auto" | "on" | "off"
}) {
  if (!code || !code.trim()) {
    return {
      mode: detectPreviewMode(code, filePath),
      compileError: {
        title: "Empty Component",
        message: "No component code was provided to preview.",
        loc: null,
      },
      html: "",
    };
  }

  const mode = detectPreviewMode(code, filePath);
  const useTailwind =
    tailwindMode === "on" ||
    (tailwindMode === "auto" && detectNeedsTailwind(code));

  const tailwindTag = useTailwind
    ? `<script src="https://cdn.tailwindcss.com"></script>`
    : "";

  const baseResetStyle = `
<style id="__preview_host_base__">
  html, body {
    margin: 0;
    padding: 0;
    min-height: 100vh;
    background-color: #000000;
  }
  #preview-root {
    min-height: 100vh;
    width: 100%;
  }
</style>`;

  if (mode === "html") {
    const trimmed = code.trim();
    const isFullDoc =
      /^<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed);

    if (isFullDoc) {
      const headMatch = trimmed.match(/<head[^>]*>([\s\S]*?)<\/head>/i);
      const bodyMatch = trimmed.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
      const headContent = headMatch ? headMatch[1] : "";
      const bodyContent = bodyMatch ? bodyMatch[1] : trimmed;

      return {
        mode,
        compileError: null,
        html: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  ${tailwindTag}
  ${headContent}
  ${baseResetStyle}
  ${buildErrorBridgeScript()}
</head>
<body>
  <div id="preview-root">${bodyContent}</div>
</body>
</html>`,
      };
    }

    return {
      mode,
      compileError: null,
      html: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  ${tailwindTag}
  ${baseResetStyle}
  ${buildErrorBridgeScript()}
</head>
<body>
  <div id="preview-root">${code}</div>
</body>
</html>`,
    };
  }

  // Detect unsupported isolated-preview patterns before transpiling
  const limitations = detectPreviewLimitations(code);
  if (limitations.length > 0) {
    return {
      mode,
      compileError: {
        title: "Unsupported in Isolated Preview",
        message: limitations.join("\n\n"),
        loc: null,
      },
      html: "",
    };
  }

  // React / JSX / TSX mode
  try {
    const normalizedPath = (filePath || "Component.jsx").replaceAll("\\", "/");
    const entry = prepareReactSource(code, normalizedPath, allFiles);

    const imports = {
      react: "https://esm.sh/react@19",
      "react/jsx-runtime": "https://esm.sh/react@19/jsx-runtime",
      "react-dom": "https://esm.sh/react-dom@19",
      "react-dom/client": "https://esm.sh/react-dom@19/client",
      "next/link": toDataModuleUrl(
        `import React from "react";
export default function Link({ href = "#", children, ...props }) {
  return React.createElement("a", { href, ...props }, children);
}`
      ),
      "next/image": toDataModuleUrl(
        `import React from "react";
export default function Image({ src, alt = "", fill, priority, ...props }) {
  const resolvedSrc = typeof src === "string" ? src : (src && src.src) || "";
  return React.createElement("img", { src: resolvedSrc, alt, ...props });
}`
      ),
      "next/navigation": toDataModuleUrl(
        `export function usePathname() { return "/"; }
export function useSearchParams() { return new URLSearchParams(); }
export function useParams() { return {}; }
export function useRouter() {
  return {
    push: () => {},
    replace: () => {},
    back: () => {},
    forward: () => {},
    refresh: () => {},
    prefetch: () => {},
  };
}
export function redirect(url) { throw new Error("Navigation redirect is disabled in preview: " + url); }
export function notFound() { throw new Error("notFound() was called inside isolated preview."); }`
      ),
      "__preview_entry__": toDataModuleUrl(entry.js),
    };

    // Map third-party packages to esm.sh
    const externalPackages = collectPackageSpecifiers(code);
    for (const pkg of externalPackages) {
      if (!imports[pkg]) {
        imports[pkg] = `https://esm.sh/${pkg}?external=react,react-dom`;
      }
    }

    // Resolve relative JS/JSX/TS/TSX imports from allFiles if present
    const relImportRegex =
      /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;
    let relMatch;
    while ((relMatch = relImportRegex.exec(code)) !== null) {
      const relSpec = relMatch[1];
      if (/\.(css|scss|sass)$/i.test(relSpec)) continue;
      const targetFile = resolveRelativeFile(normalizedPath, relSpec, allFiles);
      if (targetFile?.content) {
        const depPrepared = prepareReactSource(
          targetFile.content,
          targetFile.path.replaceAll("\\", "/"),
          allFiles
        );
        imports[relSpec] = toDataModuleUrl(depPrepared.js);
      }
    }

    const importMapJson = JSON.stringify({ imports }, null, 2);

    const mountScript = `
<script type="module">
import React from "react";
import { createRoot } from "react-dom/client";
import * as EntryModule from "__preview_entry__";

class PreviewErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error) {
    try {
      window.parent.postMessage({
        type: "repoassistant-preview-error",
        title: "Component Render Error",
        message: error && error.message ? error.message : String(error),
        stack: error && error.stack ? error.stack : ""
      }, "*");
    } catch (_) {}
  }
  render() {
    if (this.state.error) {
      return null;
    }
    return this.props.children;
  }
}

function resolveComponent(mod) {
  if (typeof mod.default === "function") return mod.default;
  if (mod.default && typeof mod.default === "object" && mod.default.$$typeof) return mod.default;
  for (const key of Object.keys(mod)) {
    const val = mod[key];
    if (typeof val === "function" && /^[A-Z]/.test(key)) {
      return val;
    }
  }
  for (const key of Object.keys(mod)) {
    if (typeof mod[key] === "function") return mod[key];
  }
  return null;
}

const Component = resolveComponent(EntryModule);
const rootEl = document.getElementById("preview-root");

if (!Component) {
  window.parent.postMessage({
    type: "repoassistant-preview-error",
    title: "No Component Export Found",
    message: "Export a React component (e.g. export default function MyComponent() { ... }) or provide valid JSX markup to preview.",
    stack: ""
  }, "*");
} else {
  const root = createRoot(rootEl);
  root.render(
    React.createElement(
      PreviewErrorBoundary,
      null,
      React.createElement(Component)
    )
  );
}
</script>`;

    return {
      mode,
      compileError: null,
      html: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  ${tailwindTag}
  ${entry.css ? `<style>${entry.css}</style>` : ""}
  ${baseResetStyle}
  ${buildErrorBridgeScript()}
  <script type="importmap">
${importMapJson}
  </script>
</head>
<body>
  <div id="preview-root"></div>
  ${mountScript}
</body>
</html>`,
    };
  } catch (err) {
    return {
      mode,
      compileError: {
        title: "Compilation Error",
        message: err?.message || "Failed to compile component code.",
        loc: err?.loc || null,
      },
      html: "",
    };
  }
}
