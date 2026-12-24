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

const ASSET_EXTENSION_REGEX = /\.(png|jpe?g|gif|webp|svg|ico|avif|mp4|webm|ogg|mov)$/i;
const CSS_EXTENSION_REGEX = /\.(css|scss|sass)$/i;

export function isPreviewableFile(filePath = "") {
  const lower = filePath.toLowerCase();
  for (const ext of PREVIEWABLE_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

export function normalizePath(p = "") {
  return String(p || "")
    .replaceAll("\\", "/")
    .replace(/^(\.\/|\/)+/, "")
    .replace(/\/{2,}/g, "/");
}

function safeDecodePath(p = "") {
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
}

export function normalizeAssetPath(p = "") {
  const unescaped = String(p || "")
    .trim()
    .replace(/\\+\s/g, " ")
    .replaceAll("\\", "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^(\.\/|\/)+/, "");
  return safeDecodePath(unescaped);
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
      !spec.startsWith("@/") &&
      !spec.startsWith("~/") &&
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

function detectNeedsTailwind(code = "", allFiles = []) {
  const combined =
    code +
    "\n" +
    allFiles
      .filter((f) => f.path?.endsWith("package.json"))
      .map((f) => f.content || "")
      .join("\n");

  return (
    /"tailwindcss"\s*:/.test(combined) ||
    /@import\s+["']tailwindcss["']/.test(code) ||
    /\bclass(Name)?\s*=\s*["'`][^"'`]*\b(flex|grid|bg-|text-|px-|py-|p-|mx-|my-|m-|rounded|border|shadow|gap-|items-|justify-|w-|h-|min-h-|max-w-|space-[xy]-|hover:|md:|lg:|sm:)/.test(
      code
    )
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

function parseJsonSafe(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const assetMetaByMap = new WeakMap();

function buildAssetMap(workspaceAssets = [], appRoot = "") {
  const map = new Map();
  const lowerMap = new Map();
  const basenameCounts = new Map();
  const basenameMap = new Map();
  const rootPrefix = normalizePath(appRoot);

  function registerKey(key, dataUrl) {
    if (!key) return;
    map.set(key, dataUrl);
    const lower = key.toLowerCase();
    if (!lowerMap.has(lower)) {
      lowerMap.set(lower, dataUrl);
    }
  }

  for (const asset of workspaceAssets) {
    if (!asset?.path || !asset?.dataUrl) continue;
    const norm = normalizeAssetPath(asset.path);
    registerKey(norm, asset.dataUrl);
    registerKey(`/${norm}`, asset.dataUrl);

    // Strip detected appRoot (e.g. "frontend/public/images/hero.png" -> "public/images/hero.png")
    const candidates = [norm];
    if (rootPrefix && norm.startsWith(`${rootPrefix}/`)) {
      const rootRel = norm.slice(rootPrefix.length + 1);
      candidates.push(rootRel);
      registerKey(rootRel, asset.dataUrl);
      registerKey(`/${rootRel}`, asset.dataUrl);
    }

    // Also register encoded variant without double-encoding
    for (const c of candidates) {
      const encoded = encodeURI(c);
      if (encoded !== c) {
        registerKey(encoded, asset.dataUrl);
        registerKey(`/${encoded}`, asset.dataUrl);
      }

      if (c.startsWith("public/")) {
        const publicRel = c.slice("public/".length);
        registerKey(publicRel, asset.dataUrl);
        registerKey(`/${publicRel}`, asset.dataUrl);
        const encodedPublic = encodeURI(publicRel);
        if (encodedPublic !== publicRel) {
          registerKey(encodedPublic, asset.dataUrl);
          registerKey(`/${encodedPublic}`, asset.dataUrl);
        }
      }
      if (c.startsWith("src/assets/")) {
        const relAssets = `assets/${c.slice("src/assets/".length)}`;
        registerKey(relAssets, asset.dataUrl);
        registerKey(`/${relAssets}`, asset.dataUrl);
      }
    }

    const base = norm.includes("/")
      ? norm.slice(norm.lastIndexOf("/") + 1).toLowerCase()
      : norm.toLowerCase();
    if (base) {
      basenameCounts.set(base, (basenameCounts.get(base) || 0) + 1);
      basenameMap.set(base, asset.dataUrl);
    }
  }

  // Drop ambiguous basenames so we never guess between two different files
  for (const [base, count] of basenameCounts.entries()) {
    if (count > 1) {
      basenameMap.delete(base);
    }
  }

  assetMetaByMap.set(map, { lowerMap, basenameMap });
  return map;
}

export function resolveAssetUrl(rawUrl = "", basePath = "", assetMap = new Map()) {
  if (!rawUrl) return null;
  const trimmed = String(rawUrl).trim();
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("blob:")
  ) {
    return trimmed;
  }

  const withoutQuery = trimmed.split(/[?#]/)[0];
  const normDirect = normalizeAssetPath(withoutQuery);
  const candidates = [
    withoutQuery,
    normDirect,
    `/${normDirect}`,
    `public/${normDirect}`,
    `/public/${normDirect}`,
  ];

  if (withoutQuery.startsWith(".")) {
    const resolvedRel = normalizeAssetPath(
      joinRelativePath(basePath, normDirect)
    );
    if (resolvedRel) {
      candidates.push(resolvedRel, `/${resolvedRel}`, `public/${resolvedRel}`);
    }
  }

  for (const candidate of candidates) {
    if (assetMap.has(candidate)) {
      console.log("[PREVIEW-ASSETS] resolveAssetUrl:", {
        rawUrl: trimmed,
        normalized: normDirect,
        found: true,
        matchType: "exact",
        matchedKey: candidate,
      });
      return assetMap.get(candidate);
    }
  }

  const meta = assetMetaByMap.get(assetMap);
  if (meta) {
    for (const candidate of candidates) {
      const lower = candidate.toLowerCase();
      if (meta.lowerMap.has(lower)) {
        console.log("[PREVIEW-ASSETS] resolveAssetUrl:", {
          rawUrl: trimmed,
          normalized: normDirect,
          found: true,
          matchType: "case-insensitive",
          matchedKey: candidate,
        });
        return meta.lowerMap.get(lower);
      }
    }

    const base = normDirect.includes("/")
      ? normDirect.slice(normDirect.lastIndexOf("/") + 1).toLowerCase()
      : normDirect.toLowerCase();
    if (base && meta.basenameMap.has(base)) {
      console.log("[PREVIEW-ASSETS] resolveAssetUrl:", {
        rawUrl: trimmed,
        normalized: normDirect,
        found: true,
        matchType: "basename",
        matchedKey: base,
      });
      return meta.basenameMap.get(base);
    }
  }

  console.log("[PREVIEW-ASSETS] resolveAssetUrl:", {
    rawUrl: trimmed,
    normalized: normDirect,
    found: false,
    matchType: "none",
  });
  return null;
}

function joinRelativePath(basePath = "", importPath = "") {
  const baseNorm = normalizePath(basePath);
  const baseDir = baseNorm.includes("/")
    ? baseNorm.slice(0, baseNorm.lastIndexOf("/"))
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
  return resolved.join("/");
}

function getAliasRoots(allFiles = [], appRoot = "") {
  const roots = [];
  const prefix = normalizePath(appRoot);
  const joinRoot = (p) => {
    const clean = normalizePath(p);
    return prefix ? (clean ? `${prefix}/${clean}` : prefix) : clean;
  };

  const configFile =
    allFiles.find((f) => {
      const p = normalizePath(f.path);
      return p === joinRoot("jsconfig.json") || p === joinRoot("tsconfig.json");
    }) ||
    allFiles.find((f) => {
      const p = normalizePath(f.path);
      return p === "jsconfig.json" || p === "tsconfig.json";
    });

  if (configFile?.content) {
    const parsed = parseJsonSafe(configFile.content);
    const paths = parsed?.compilerOptions?.paths;
    if (paths && typeof paths === "object") {
      for (const [aliasKey, targets] of Object.entries(paths)) {
        if (Array.isArray(targets) && targets[0]) {
          roots.push({
            prefix: aliasKey.replace(/\*$/, ""),
            target: joinRoot(String(targets[0]).replace(/\*$/, "")),
          });
        }
      }
    }
  }
  // Common defaults for Next.js / Vite
  if (!roots.some((r) => r.prefix === "@/")) {
    const srcCheck = prefix ? `${prefix}/src/` : "src/";
    const hasSrc = allFiles.some((f) => normalizePath(f.path).startsWith(srcCheck));
    roots.push({ prefix: "@/", target: hasSrc ? srcCheck : prefix ? `${prefix}/` : "" });
  }
  return roots;
}

function resolveProjectFile(basePath, importPath, allFiles = [], aliasRoots = []) {
  let target = null;

  if (importPath.startsWith(".")) {
    target = joinRelativePath(basePath, importPath);
  } else {
    for (const alias of aliasRoots) {
      if (importPath.startsWith(alias.prefix)) {
        target = normalizePath(alias.target + importPath.slice(alias.prefix.length));
        break;
      }
    }
    if (!target && importPath.startsWith("/")) {
      target = normalizePath(importPath);
    }
  }

  if (!target) return null;

  const candidates = [
    target,
    `${target}.jsx`,
    `${target}.tsx`,
    `${target}.js`,
    `${target}.ts`,
    `${target}.mjs`,
    `${target}.css`,
    `${target}/index.jsx`,
    `${target}/index.tsx`,
    `${target}/index.js`,
    `${target}/index.ts`,
  ];

  for (const candidate of candidates) {
    const found = allFiles.find((f) => normalizePath(f.path) === candidate);
    if (found) return found;
  }

  return null;
}

function rewriteCssAssetUrls(css = "", cssPath = "", assetMap = new Map(), missingAssets = new Set()) {
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, rawUrl) => {
    const trimmed = rawUrl.trim();
    if (
      !trimmed ||
      trimmed.startsWith("data:") ||
      trimmed.startsWith("http://") ||
      trimmed.startsWith("https://") ||
      trimmed.startsWith("#")
    ) {
      return full;
    }
    const resolved = resolveAssetUrl(trimmed, cssPath, assetMap);
    if (resolved) {
      return `url(${quote || '"'}${resolved}${quote || '"'})`;
    }
    missingAssets.add(trimmed);
    return full;
  });
}

function extractRouteFromPath(filePath, routerType) {
  const norm = normalizePath(filePath);
  if (routerType === "next-app") {
    let rel = norm
      .replace(/^(?:src\/)?app\//, "")
      .replace(/\/?page\.(jsx|tsx|js|ts)$/, "");
    // Strip Next.js route groups like (marketing)
    rel = rel
      .split("/")
      .filter((seg) => seg && !/^\(.*\)$/.test(seg))
      .join("/");
    return rel ? `/${rel}` : "/";
  }
  if (routerType === "next-pages") {
    let rel = norm
      .replace(/^(?:src\/)?pages\//, "")
      .replace(/\.(jsx|tsx|js|ts)$/, "")
      .replace(/\/?index$/, "");
    return rel ? `/${rel}` : "/";
  }
  return "/";
}

const PREFERRED_APP_ROOT_ORDER = [
  "",
  "frontend",
  "client",
  "web",
  "site",
  "app",
  "ui",
];

function collectCandidateRoots(files = []) {
  const roots = new Set([""]);

  for (const file of files) {
    const n = normalizePath(file.path);
    const parts = n.split("/");
    const fileName = parts[parts.length - 1];
    const dir = parts.slice(0, -1).join("/");

    // Any directory containing package.json, index.html, or framework config
    if (
      /^(package\.json|index\.html|vite\.config\.(js|mjs|ts|cjs)|next\.config\.(js|mjs|ts|cjs))$/i.test(
        fileName
      )
    ) {
      roots.add(dir);
    }

    // Any parent directory of src/, app/, or pages/
    for (let i = 0; i < parts.length - 1; i++) {
      if (parts[i] === "src" || parts[i] === "app" || parts[i] === "pages") {
        roots.add(parts.slice(0, i).join("/"));
      }
    }
  }

  return Array.from(roots).sort((a, b) => {
    const depthA = a ? a.split("/").length : 0;
    const depthB = b ? b.split("/").length : 0;
    if (depthA !== depthB) return depthA - depthB;
    const prefA = PREFERRED_APP_ROOT_ORDER.indexOf(a.toLowerCase());
    const prefB = PREFERRED_APP_ROOT_ORDER.indexOf(b.toLowerCase());
    if (prefA !== -1 && prefB !== -1) return prefA - prefB;
    if (prefA !== -1) return -1;
    if (prefB !== -1) return 1;
    return a.localeCompare(b);
  });
}

function detectProjectEntryAtRoot(rootPrefix, files) {
  const relOf = (p) => {
    const n = normalizePath(p);
    if (!rootPrefix) return n;
    if (n.startsWith(`${rootPrefix}/`)) return n.slice(rootPrefix.length + 1);
    return null;
  };

  const rootedFiles = [];
  for (const f of files) {
    const rel = relOf(f.path);
    if (rel !== null) {
      rootedFiles.push({ file: f, rel, full: normalizePath(f.path) });
    }
  }

  const byRel = (target) => rootedFiles.find((item) => item.rel === target);
  const pkgItem = byRel("package.json");
  const pkg = pkgItem?.file?.content ? parseJsonSafe(pkgItem.file.content) : null;
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  const hasNext = Boolean(deps.next);
  const hasVite =
    Boolean(deps.vite) ||
    rootedFiles.some((item) => /^vite\.config\.(js|mjs|ts|cjs)$/i.test(item.rel));

  // 1. Next.js App Router (supports app/ and src/app/)
  const appPages = rootedFiles.filter((item) =>
    /^(?:src\/)?app\/(?:.*\/)?page\.(jsx|tsx|js|ts)$/.test(item.rel)
  );
  if (
    appPages.length > 0 ||
    (hasNext && rootedFiles.some((item) => /^(?:src\/)?app\//.test(item.rel)))
  ) {
    const layout = rootedFiles.find((item) =>
      /^(?:src\/)?app\/layout\.(jsx|tsx|js|ts)$/.test(item.rel)
    );
    const routes = appPages
      .map((item) => ({
        route: extractRouteFromPath(item.rel, "next-app"),
        path: item.full,
      }))
      .sort((a, b) =>
        a.route === "/" ? -1 : b.route === "/" ? 1 : a.route.localeCompare(b.route)
      );

    const globalCss = rootedFiles
      .filter((item) => /^(?:src\/)?app\/globals\.css$/i.test(item.rel))
      .map((item) => item.full);

    if (routes.length > 0) {
      return {
        appRoot: rootPrefix,
        framework: "nextjs-app",
        frameworkLabel: "Next.js (App Router)",
        entryFile: routes[0].path,
        layoutFile: layout ? layout.full : null,
        routes,
        globalCss,
        hasTailwind: Boolean(deps.tailwindcss),
      };
    }
  }

  // 2. Next.js Pages Router (supports pages/ and src/pages/)
  const pagesRoutes = rootedFiles.filter(
    (item) =>
      /^(?:src\/)?pages\/.+\.(jsx|tsx|js|ts)$/.test(item.rel) &&
      !item.rel.includes("/api/") &&
      !/^pages\/api\//.test(item.rel) &&
      !/\/_(app|document|error)\./.test(item.rel) &&
      !/^_(app|document|error)\./.test(item.rel.replace(/^(?:src\/)?pages\//, ""))
  );
  if (pagesRoutes.length > 0) {
    const routes = pagesRoutes
      .map((item) => ({
        route: extractRouteFromPath(item.rel, "next-pages"),
        path: item.full,
      }))
      .sort((a, b) =>
        a.route === "/" ? -1 : b.route === "/" ? 1 : a.route.localeCompare(b.route)
      );

    const globalCss = rootedFiles
      .filter((item) => /^(?:src\/)?styles\/globals\.css$/i.test(item.rel))
      .map((item) => item.full);

    return {
      appRoot: rootPrefix,
      framework: "nextjs-pages",
      frameworkLabel: "Next.js (Pages Router)",
      entryFile: routes[0].path,
      layoutFile: null,
      routes,
      globalCss,
      hasTailwind: Boolean(deps.tailwindcss),
    };
  }

  // 3. Vite / React applications (supports index.html + src/main.*, src/App.*, App.*)
  const indexHtmlItem = byRel("index.html");
  const viteMainMatch = indexHtmlItem?.file?.content?.match(
    /<script[^>]*\bsrc\s*=\s*['"](\.?\/?src\/[^'"]+\.(?:jsx|tsx|js|ts))['"]/i
  );
  const viteMainRel = viteMainMatch ? normalizePath(viteMainMatch[1]) : null;

  const reactCandidates = [
    "src/App.jsx",
    "src/App.tsx",
    "src/App.js",
    "src/App.ts",
    "App.jsx",
    "App.tsx",
    "App.js",
    "App.ts",
    ...(viteMainRel ? [viteMainRel] : []),
    "src/main.jsx",
    "src/main.tsx",
    "src/main.js",
    "src/main.ts",
    "src/index.jsx",
    "src/index.tsx",
    "src/index.js",
    "src/index.ts",
  ];

  for (const candidate of reactCandidates) {
    const match = byRel(candidate);
    if (match) {
      const globalCss = rootedFiles
        .filter((item) => /^(?:src\/)?(index|globals|app)\.css$/i.test(item.rel))
        .map((item) => item.full);
      const isVite = hasVite || Boolean(viteMainRel);
      return {
        appRoot: rootPrefix,
        framework: isVite ? "react-vite" : "react",
        frameworkLabel: isVite ? "React + Vite" : "React",
        entryFile: match.full,
        layoutFile: null,
        routes: [{ route: "/", path: match.full }],
        globalCss,
        hasTailwind: Boolean(deps.tailwindcss),
      };
    }
  }

  // 4. Plain HTML entry
  const htmlEntry =
    indexHtmlItem ||
    byRel("public/index.html") ||
    rootedFiles.find((item) => /^[^/]+\.html?$/i.test(item.rel));

  if (htmlEntry) {
    return {
      appRoot: rootPrefix,
      framework: "html",
      frameworkLabel: "HTML / CSS",
      entryFile: htmlEntry.full,
      layoutFile: null,
      routes: [{ route: "/", path: htmlEntry.full }],
      globalCss: [],
      hasTailwind: Boolean(deps.tailwindcss),
    };
  }

  return null;
}

export function detectProjectEntry(workspaceFiles = []) {
  const files = workspaceFiles.filter((f) => f && f.path);
  const searchedRoots = collectCandidateRoots(files);

  for (const rootPrefix of searchedRoots) {
    const detected = detectProjectEntryAtRoot(rootPrefix, files);
    if (detected) {
      return {
        ...detected,
        diagnostics: {
          searchedRoots: searchedRoots.map((r) => r || "/"),
          totalFiles: files.length,
        },
      };
    }
  }

  const candidateEntries = files
    .map((f) => normalizePath(f.path))
    .filter((p) =>
      /(index\.html?|App\.(jsx|tsx|js|ts)|main\.(jsx|tsx|js|ts)|page\.(jsx|tsx|js|ts)|package\.json)$/i.test(
        p
      )
    )
    .slice(0, 20);

  return {
    appRoot: "",
    framework: "unknown",
    frameworkLabel: "Standalone Component",
    entryFile: null,
    layoutFile: null,
    routes: [],
    globalCss: [],
    hasTailwind: false,
    diagnostics: {
      searchedRoots: searchedRoots.map((r) => r || "/"),
      candidateEntries,
      totalFiles: files.length,
    },
  };
}

function rewriteAssetImportsAndStrings(code, filePath, assetMap, missingAssets) {
  let out = code;

  // Rewrite static ES imports of image and video assets into data URL module constants
  let imgIdx = 0;
  out = out.replace(
    /^\s*import\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+['"]([^'"]+\.(?:png|jpe?g|gif|webp|svg|ico|avif|mp4|webm|ogg|mov))['"];?\s*$/gim,
    (_full, ident, assetPath) => {
      const resolved = resolveAssetUrl(assetPath, filePath, assetMap);
      if (resolved) {
        return `const ${ident} = ${JSON.stringify(resolved)};`;
      }
      missingAssets.add(assetPath);
      return `const ${ident} = ${JSON.stringify(assetPath)};`;
    }
  );

  // Rewrite literal src="/images/..." or src="./assets/..." string attributes when asset exists
  out = out.replace(
    /(\b(?:src|href|poster|backgroundImage)\s*[:=]\s*)(['"`])([^'"`]+)\2/gi,
    (full, prefix, quote, val) => {
      if (!ASSET_EXTENSION_REGEX.test(val.split(/[?#]/)[0])) return full;
      const resolved = resolveAssetUrl(val, filePath, assetMap);
      if (resolved) {
        return `${prefix}${quote}${resolved}${quote}`;
      }
      if (
        !val.startsWith("http://") &&
        !val.startsWith("https://") &&
        !val.startsWith("data:")
      ) {
        missingAssets.add(val);
      }
      return full;
    }
  );

  // Rewrite CSS-in-JS url('/images/...') strings
  out = out.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, rawUrl) => {
    const trimmed = rawUrl.trim();
    if (!ASSET_EXTENSION_REGEX.test(trimmed.split(/[?#]/)[0])) return full;
    const resolved = resolveAssetUrl(trimmed, filePath, assetMap);
    if (resolved) {
      return `url(${quote || "'"}${resolved}${quote || "'"})`;
    }
    if (
      !trimmed.startsWith("http://") &&
      !trimmed.startsWith("https://") &&
      !trimmed.startsWith("data:")
    ) {
      missingAssets.add(trimmed);
    }
    return full;
  });

  // Avoid unused lint complaint in strict cases
  void imgIdx;
  return out;
}

function detectReactMajorVersion(allFiles = [], appRoot = "") {
  const prefix = normalizePath(appRoot);
  const pkgPath = prefix ? `${prefix}/package.json` : "package.json";
  const pkgFile =
    allFiles.find((f) => normalizePath(f.path) === pkgPath) ||
    allFiles.find((f) => normalizePath(f.path) === "package.json");
  if (!pkgFile?.content) return "19";
  const pkg = parseJsonSafe(pkgFile.content);
  const raw =
    pkg?.dependencies?.react || pkg?.devDependencies?.react || "19";
  const match = String(raw).match(/(\d+)/);
  if (match && match[1] === "18") return "18";
  return "19";
}

function isMountEntryCode(code = "") {
  return /\b(createRoot|ReactDOM\.render|hydrateRoot)\s*\(/.test(code);
}

function rewriteRelativeImportSpecifiers(code, specifierRewriteMap) {
  let out = code;
  for (const [originalSpec, uniqueId] of specifierRewriteMap.entries()) {
    const escaped = originalSpec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(
      `((?:import|export)\\s+(?:[\\s\\S]*?\\s+from\\s+)?)(['"])${escaped}\\2`,
      "g"
    );
    out = out.replace(regex, `$1$2${uniqueId}$2`);
  }
  return out;
}

function prepareReactSource(
  rawCode,
  filePath = "Component.jsx",
  allFiles = [],
  aliasRoots = [],
  assetMap = new Map(),
  collectedCss = [],
  missingAssets = new Set(),
  visitedCss = new Set(),
  specifiersToMap = [],
  options = {}
) {
  const { isMountEntry = false } = options;
  let code = rawCode.replace(/^\s*['"]use (client|server)['"];?\s*/gm, "");

  // Handle CSS Module imports: import styles from "./Foo.module.css"
  code = code.replace(
    /^\s*import\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+['"]([^'"]+\.module\.(?:css|scss|sass))['"];?\s*$/gm,
    (_full, ident, cssPath) => {
      const matched = resolveProjectFile(filePath, cssPath, allFiles, aliasRoots);
      if (matched?.content) {
        const cssNorm = normalizePath(matched.path);
        if (!visitedCss.has(cssNorm)) {
          visitedCss.add(cssNorm);
          const cleaned = matched.content.replace(
            /@import\s+["']tailwindcss["']\s*;?/g,
            ""
          );
          collectedCss.push(
            rewriteCssAssetUrls(cleaned, cssNorm, assetMap, missingAssets)
          );
        }
      }
      return `const ${ident} = new Proxy({}, { get: (_, prop) => String(prop) });`;
    }
  );

  // Inline side-effect relative/aliased CSS imports: import "./index.css"
  code = code.replace(
    /^\s*import\s+['"]([^'"]+\.(?:css|scss|sass))['"];?\s*$/gm,
    (_full, cssPath) => {
      const matched = resolveProjectFile(filePath, cssPath, allFiles, aliasRoots);
      if (matched?.content) {
        const cssNorm = normalizePath(matched.path);
        if (!visitedCss.has(cssNorm)) {
          visitedCss.add(cssNorm);
          const cleaned = matched.content.replace(
            /@import\s+["']tailwindcss["']\s*;?/g,
            ""
          );
          collectedCss.push(
            rewriteCssAssetUrls(cleaned, cssNorm, assetMap, missingAssets)
          );
        }
      }
      return "";
    }
  );

  // Rewrite next/font/google and next/font/local imports to safe font factory shims
  code = code.replace(
    /^\s*import\s+\{([^}]+)\}\s+from\s+['"]next\/font\/(?:google|local)['"];?\s*$/gm,
    (_full, names) => {
      const decls = names
        .split(",")
        .map((n) => n.trim().split(/\s+as\s+/).pop())
        .filter(Boolean)
        .map(
          (name) =>
            `const ${name} = () => ({ className: "", variable: "", style: {} });`
        );
      return decls.join("\n");
    }
  );
  code = code.replace(
    /^\s*import\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+['"]next\/font\/local['"];?\s*$/gm,
    (_full, name) => `const ${name} = () => ({ className: "", variable: "", style: {} });`
  );

  // Rewrite image imports and string paths
  code = rewriteAssetImportsAndStrings(code, filePath, assetMap, missingAssets);

  // Collect JS/JSX/TS/TSX imports to recursively bundle into import map
  const importRegex =
    /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let match;
  while ((match = importRegex.exec(code)) !== null) {
    const spec = match[1];
    if (
      spec &&
      !CSS_EXTENSION_REGEX.test(spec) &&
      !ASSET_EXTENSION_REGEX.test(spec.split(/[?#]/)[0])
    ) {
      specifiersToMap.push({ from: filePath, spec });
    }
  }

  // Raw JSX snippet support (skip auto-export rewriting for mount entries like src/main.jsx)
  if (!isMountEntry) {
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
  }

  // Ensure React is in scope for classic JSX runtime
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

  return transformed.code;
}

function buildRuntimeHelpersScript(assetMap = new Map(), initialRoute = "/") {
  const assetJson = JSON.stringify(Object.fromEntries(assetMap.entries()));

  return `
<script>
window.process = window.process || { env: { NODE_ENV: "development" } };
window.__PREVIEW_ASSETS__ = ${assetJson};
window.__PREVIEW_ROUTE__ = ${JSON.stringify(initialRoute)};
(function() {
  function sendError(title, message, stack) {
    try {
      window.parent.postMessage({
        type: 'repoassistant-preview-error',
        title: String(title || 'Runtime Error'),
        message: String(message || 'An error occurred while rendering the preview.'),
        stack: stack ? String(stack) : ''
      }, '*');
    } catch (_) {}
  }

  function reportMissingAsset(src) {
    try {
      window.parent.postMessage({
        type: 'repoassistant-preview-missing-asset',
        src: String(src || '')
      }, '*');
    } catch (_) {}
  }

  window.__PREVIEW_NAVIGATE__ = function(href) {
    if (!href || typeof href !== 'string') return;
    if (/^(https?:|mailto:|tel:|#)/i.test(href)) {
      if (href.startsWith('#')) {
        var el = document.querySelector(href);
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      }
      return;
    }
    window.parent.postMessage({
      type: 'repoassistant-preview-navigate',
      route: href.split(/[?#]/)[0] || '/'
    }, '*');
  };

  window.addEventListener('error', function(event) {
    var target = event.target;
    if (target && (target.tagName === 'IMG' || target.tagName === 'VIDEO' || target.tagName === 'SOURCE')) {
      var badSrc = target.getAttribute('src') || '';
      if (badSrc && !badSrc.startsWith('data:')) {
        var cleanedSrc = badSrc
          .replace(/\\\\+\s/g, ' ')
          .replace(/\\\\/g, '/')
          .replace(/\\/{2,}/g, '/')
          .replace(/^(\\.\\/|\\/)+/, '');
        var decodedSrc = cleanedSrc;
        try { decodedSrc = decodeURIComponent(cleanedSrc); } catch (_) {}
        var resolved =
          window.__PREVIEW_ASSETS__[badSrc] ||
          window.__PREVIEW_ASSETS__[cleanedSrc] ||
          window.__PREVIEW_ASSETS__['/' + cleanedSrc] ||
          window.__PREVIEW_ASSETS__[decodedSrc] ||
          window.__PREVIEW_ASSETS__['/' + decodedSrc] ||
          window.__PREVIEW_ASSETS__['public/' + decodedSrc];
        if (resolved) {
          target.setAttribute('src', resolved);
          if (target.tagName === 'SOURCE' && target.parentElement && target.parentElement.tagName === 'VIDEO') {
            target.parentElement.load();
          } else if (target.tagName === 'VIDEO') {
            target.load();
          }
          return;
        }
      }
      if (!target.dataset.__missingMarked) {
        target.dataset.__missingMarked = '1';
        if (target.tagName === 'IMG') {
          target.style.border = '1px dashed #ef4444';
          target.style.background = '#1a0a0a';
          target.style.color = '#fca5a5';
          target.style.minHeight = target.style.minHeight || '48px';
          target.style.minWidth = target.style.minWidth || '80px';
          target.style.display = 'inline-block';
          target.title = 'Missing image: ' + badSrc;
        }
        reportMissingAsset(badSrc);
      }
      return;
    }
    var msg = event.message || (event.error && event.error.message) || 'Uncaught script error';
    var stack = event.error && event.error.stack ? event.error.stack : '';
    sendError('Runtime Error', msg, stack);
  }, true);

  window.addEventListener('unhandledrejection', function(event) {
    var reason = event.reason;
    var msg = (reason && reason.message) ? reason.message : String(reason || 'Unhandled promise rejection');
    var stack = (reason && reason.stack) ? reason.stack : '';
    sendError('Async Runtime Error', msg, stack);
  });

  // Intercept in-site anchor clicks so multi-page previews navigate cleanly
  document.addEventListener('click', function(event) {
    var a = event.target && event.target.closest ? event.target.closest('a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (href.startsWith('/') && !href.startsWith('//')) {
      event.preventDefault();
      window.__PREVIEW_NAVIGATE__(href);
    }
  });
})();
</script>`;
}

function buildImportMapWithShims(entryDataUrl, extraImports = {}, reactMajor = "19") {
  const reactVer = reactMajor === "18" ? "18" : "19";
  return {
    react: `https://esm.sh/react@${reactVer}`,
    "react/jsx-runtime": `https://esm.sh/react@${reactVer}/jsx-runtime`,
    "react-dom": `https://esm.sh/react-dom@${reactVer}?external=react`,
    "react-dom/client": `https://esm.sh/react-dom@${reactVer}/client?external=react`,
    "next/link": toDataModuleUrl(
      `import React from "react";
export default function Link({ href = "#", onClick, children, ...props }) {
  const handleClick = (e) => {
    if (onClick) onClick(e);
    if (!e.defaultPrevented && typeof href === "string" && href.startsWith("/")) {
      e.preventDefault();
      window.__PREVIEW_NAVIGATE__?.(href);
    }
  };
  return React.createElement("a", { href, onClick: handleClick, ...props }, children);
}`
    ),
    "next/image": toDataModuleUrl(
      `import React from "react";
export default function Image({ src, alt = "", fill, priority, unoptimized, ...props }) {
  let resolvedSrc = typeof src === "string" ? src : (src && src.src) || "";
  if (resolvedSrc && window.__PREVIEW_ASSETS__) {
    resolvedSrc = window.__PREVIEW_ASSETS__[resolvedSrc] || window.__PREVIEW_ASSETS__[resolvedSrc.replace(/^\\.?\\//, "")] || resolvedSrc;
  }
  const style = fill ? { ...(props.style || {}), position: "absolute", inset: 0, width: "100%", height: "100%" } : props.style;
  return React.createElement("img", { src: resolvedSrc, alt, ...props, style });
}`
    ),
    "next/navigation": toDataModuleUrl(
      `export function usePathname() { return window.__PREVIEW_ROUTE__ || "/"; }
export function useSearchParams() { return new URLSearchParams(); }
export function useParams() { return {}; }
export function useRouter() {
  return {
    push: (url) => window.__PREVIEW_NAVIGATE__?.(url),
    replace: (url) => window.__PREVIEW_NAVIGATE__?.(url),
    back: () => {},
    forward: () => {},
    refresh: () => {},
    prefetch: () => {},
  };
}
export function redirect(url) { throw new Error("Navigation redirect is disabled in preview: " + url); }
export function notFound() { throw new Error("notFound() was called inside isolated preview."); }`
    ),
    "next/head": toDataModuleUrl(
      `export default function Head({ children }) { return null; }`
    ),
    "__preview_entry__": entryDataUrl,
    ...extraImports,
  };
}

function bundleModuleGraph({
  entryFilePath,
  entryCode,
  allFiles = [],
  workspaceAssets = [],
  appRoot = "",
}) {
  const aliasRoots = getAliasRoots(allFiles, appRoot);
  const assetMap = buildAssetMap(workspaceAssets, appRoot);
  const reactMajor = detectReactMajorVersion(allFiles, appRoot);
  const collectedCss = [];
  const visitedCss = new Set();
  const missingAssets = new Set();
  const serverOnlyIssues = [];
  const unresolvedLocalImports = [];
  const compiledModules = new Map(); // normalized path -> { modId, dataUrl }
  const extraImports = {};
  let moduleCounter = 0;

  const SHIM_BUILTINS = new Set([
    "react",
    "react/jsx-runtime",
    "react-dom",
    "react-dom/client",
    "next/link",
    "next/image",
    "next/navigation",
    "next/head",
  ]);

  function compileRecursive(filePath, rawCode, { isEntry = false } = {}) {
    const norm = normalizePath(filePath);
    if (compiledModules.has(norm)) {
      return compiledModules.get(norm);
    }

    const modId = isEntry ? "__preview_entry__" : `__preview_mod_${moduleCounter++}__`;
    // Reserve slot immediately to handle circular imports cleanly
    const record = { modId, dataUrl: "" };
    compiledModules.set(norm, record);

    const specifiersToMap = [];
    const isMountEntry = isEntry && isMountEntryCode(rawCode);
    let js = prepareReactSource(
      rawCode,
      norm,
      allFiles,
      aliasRoots,
      assetMap,
      collectedCss,
      missingAssets,
      visitedCss,
      specifiersToMap,
      { isMountEntry }
    );

    const rewriteMap = new Map();

    for (const { from, spec } of specifiersToMap) {
      if (SERVER_ONLY_MODULES.has(spec) || spec.startsWith("node:")) {
        serverOnlyIssues.push(`${norm}: "${spec}"`);
        continue;
      }

      if (
        spec.startsWith(".") ||
        spec.startsWith("/") ||
        spec.startsWith("@/") ||
        spec.startsWith("~/")
      ) {
        const target = resolveProjectFile(from, spec, allFiles, aliasRoots);
        if (target?.content && !CSS_EXTENSION_REGEX.test(target.path)) {
          const depRecord = compileRecursive(target.path, target.content);
          rewriteMap.set(spec, depRecord.modId);
        } else if (!target) {
          unresolvedLocalImports.push(`${norm}: "${spec}"`);
        }
      } else if (
        !spec.startsWith("http://") &&
        !spec.startsWith("https://") &&
        !SHIM_BUILTINS.has(spec)
      ) {
        extraImports[spec] = `https://esm.sh/${spec}?external=react,react-dom`;
      }
    }

    if (rewriteMap.size > 0) {
      js = rewriteRelativeImportSpecifiers(js, rewriteMap);
    }

    const dataUrl = toDataModuleUrl(js);
    record.dataUrl = dataUrl;
    if (!isEntry) {
      extraImports[modId] = dataUrl;
    }

    return record;
  }

  const entryRecord = compileRecursive(entryFilePath, entryCode, { isEntry: true });

  return {
    entryUrl: entryRecord.dataUrl,
    extraImports,
    css: collectedCss.join("\n"),
    assetMap,
    reactMajor,
    isMountEntry: isMountEntryCode(entryCode),
    missingAssets: Array.from(missingAssets),
    serverOnlyIssues,
    unresolvedLocalImports,
  };
}

function buildReactMountScript({ isMountEntry = false } = {}) {
  if (isMountEntry) {
    return `
<script type="module">
import "__preview_entry__";
</script>`;
  }

  return `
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
    message: "Export a React component (e.g. export default function App() { ... }) to preview it.",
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
}

export function buildPreviewDocument({
  code = "",
  filePath = "",
  allFiles = [],
  workspaceAssets = [],
  tailwindMode = "auto",
  activeRoute = "/",
}) {
  if (!code || !code.trim()) {
    return {
      mode: detectPreviewMode(code, filePath),
      compileError: {
        title: "Empty Component",
        message: "No component code was provided to preview.",
        loc: null,
      },
      missingAssets: [],
      html: "",
    };
  }

  const mode = detectPreviewMode(code, filePath);
  const useTailwind =
    tailwindMode === "on" ||
    (tailwindMode === "auto" && detectNeedsTailwind(code, allFiles));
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

  const assetMap = buildAssetMap(workspaceAssets);
  const missingAssets = new Set();

  if (mode === "html") {
    const aliasRoots = getAliasRoots(allFiles);

    // Inline local <link rel="stylesheet" href="..."> from allFiles and rewrite url(...) inside
    let htmlProcessed = code.replace(
      /<link\b[^>]*\bhref\s*=\s*(['"])([^'"]+)\1[^>]*>/gi,
      (full, _quote, rawHref) => {
        if (!/\brel\s*=\s*['"]?stylesheet['"]?/i.test(full)) return full;
        const href = rawHref.trim();
        if (!href || /^(https?:|\/\/|data:)/i.test(href)) return full;
        const normHref = normalizeAssetPath(href.split(/[?#]/)[0]);
        const matchedCss =
          resolveProjectFile(filePath, normHref, allFiles, aliasRoots) ||
          allFiles.find(
            (f) => normalizeAssetPath(f.path).toLowerCase() === normHref.toLowerCase()
          );
        if (matchedCss?.content) {
          const rewritten = rewriteCssAssetUrls(
            matchedCss.content,
            matchedCss.path,
            assetMap,
            missingAssets
          );
          return `<style data-inlined-from="${matchedCss.path}">\n${rewritten}\n</style>`;
        }
        return full;
      }
    );

    // Inline local <script src="..."></script> from allFiles
    htmlProcessed = htmlProcessed.replace(
      /<script\b[^>]*\bsrc\s*=\s*(['"])([^'"]+)\1[^>]*>\s*<\/script>/gi,
      (full, _quote, rawSrc) => {
        const src = rawSrc.trim();
        if (!src || /^(https?:|\/\/|data:)/i.test(src)) return full;
        const normSrc = normalizeAssetPath(src.split(/[?#]/)[0]);
        const matchedJs =
          resolveProjectFile(filePath, normSrc, allFiles, aliasRoots) ||
          allFiles.find(
            (f) => normalizeAssetPath(f.path).toLowerCase() === normSrc.toLowerCase()
          );
        if (matchedJs?.content) {
          return `<script data-inlined-from="${matchedJs.path}">\n${matchedJs.content}\n</script>`;
        }
        return full;
      }
    );

    const htmlWithAssets = htmlProcessed
      .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, rawUrl) => {
        const trimmed = rawUrl.trim();
        if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("http") || trimmed.startsWith("#")) return full;
        const resolved = resolveAssetUrl(trimmed, filePath, assetMap);
        if (resolved) return `url(${quote || '"'}${resolved}${quote || '"'})`;
        missingAssets.add(trimmed);
        return full;
      })
      .replace(/(\b(?:src|poster)\s*=\s*)(['"])([^'"]+)\2/gi, (full, prefix, quote, rawUrl) => {
        const trimmed = rawUrl.trim();
        if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("http")) return full;
        const resolved = resolveAssetUrl(trimmed, filePath, assetMap);
        if (resolved) return `${prefix}${quote}${resolved}${quote}`;
        if (ASSET_EXTENSION_REGEX.test(trimmed.split(/[?#]/)[0])) {
          missingAssets.add(trimmed);
        }
        return full;
      });

    const trimmed = htmlWithAssets.trim();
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
        missingAssets: Array.from(missingAssets),
        html: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  ${tailwindTag}
  ${headContent}
  ${baseResetStyle}
  ${buildRuntimeHelpersScript(assetMap, activeRoute)}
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
      missingAssets: Array.from(missingAssets),
      html: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  ${tailwindTag}
  ${baseResetStyle}
  ${buildRuntimeHelpersScript(assetMap, activeRoute)}
</head>
<body>
  <div id="preview-root">${htmlWithAssets}</div>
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
      missingAssets: [],
      html: "",
    };
  }

  try {
    const normalizedPath = normalizePath(filePath || "Component.jsx");
    const bundled = bundleModuleGraph({
      entryFilePath: normalizedPath,
      entryCode: code,
      allFiles,
      workspaceAssets,
    });

    const imports = buildImportMapWithShims(bundled.entryUrl, bundled.extraImports);
    const importMapJson = JSON.stringify({ imports }, null, 2);

    return {
      mode,
      compileError: null,
      missingAssets: bundled.missingAssets,
      html: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  ${tailwindTag}
  ${bundled.css ? `<style>${bundled.css}</style>` : ""}
  ${baseResetStyle}
  ${buildRuntimeHelpersScript(bundled.assetMap, activeRoute)}
  <script type="importmap">
${importMapJson}
  </script>
</head>
<body>
  <div id="preview-root"></div>
  ${buildReactMountScript()}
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
      missingAssets: [],
      html: "",
    };
  }
}

export function buildSitePreviewDocument({
  workspaceFiles = [],
  workspaceAssets = [],
  activeRoute = "/",
  tailwindMode = "auto",
}) {
  const project = detectProjectEntry(workspaceFiles);

  if (!project.entryFile) {
    const diag = project.diagnostics || {};
    const searched = (diag.searchedRoots || ["/"]).join(", ");
    const candidates =
      diag.candidateEntries && diag.candidateEntries.length > 0
        ? diag.candidateEntries.join(", ")
        : "none";

    return {
      project,
      mode: "site",
      compileError: {
        title: "No Application Entry Point Found",
        message: [
          "Could not locate a Next.js app/page, pages/index, React/Vite entry (src/App.jsx, src/main.jsx, etc.), or index.html.",
          `Files scanned: ${diag.totalFiles ?? workspaceFiles.length}`,
          `Searched directories: ${searched}`,
          `Candidate entry files found: ${candidates}`,
        ].join("\n"),
        loc: null,
      },
      missingAssets: [],
      html: "",
    };
  }

  // Pick the active route's file if available
  const routeEntry =
    project.routes.find((r) => r.route === activeRoute) || project.routes[0];
  const entryFileObj = workspaceFiles.find(
    (f) => normalizePath(f.path) === routeEntry.path
  );

  if (!entryFileObj?.content) {
    return {
      project,
      mode: "site",
      compileError: {
        title: "Entry File Empty",
        message: `Entry file ${routeEntry.path} has no content.`,
        loc: null,
      },
      missingAssets: [],
      html: "",
    };
  }

  // Plain HTML site
  if (project.framework === "html") {
    const htmlDoc = buildPreviewDocument({
      code: entryFileObj.content,
      filePath: entryFileObj.path,
      allFiles: workspaceFiles,
      workspaceAssets,
      tailwindMode,
      activeRoute: routeEntry.route,
    });
    return { project, ...htmlDoc };
  }

  // React / Next.js site: collect global CSS upfront
  const assetMap = buildAssetMap(workspaceAssets, project.appRoot || "");
  const missingAssets = new Set();
  const globalCssBlocks = [];

  for (const cssPath of project.globalCss) {
    const cssFile = workspaceFiles.find((f) => normalizePath(f.path) === cssPath);
    if (cssFile?.content) {
      const cleaned = cssFile.content.replace(
        /@import\s+["']tailwindcss["']\s*;?/g,
        ""
      );
      globalCssBlocks.push(
        rewriteCssAssetUrls(cleaned, cssPath, assetMap, missingAssets)
      );
    }
  }

  // Check if route page is an unsupported Server Component
  const limitations = detectPreviewLimitations(entryFileObj.content);
  if (limitations.length > 0) {
    return {
      project,
      mode: "site",
      compileError: {
        title: "Unsupported in Isolated Preview",
        message: `Route "${routeEntry.route}" (${routeEntry.path}) cannot be rendered directly:\n\n${limitations.join("\n\n")}`,
        loc: null,
      },
      missingAssets: Array.from(missingAssets),
      html: "",
    };
  }

  try {
    const bundled = bundleModuleGraph({
      entryFilePath: routeEntry.path,
      entryCode: entryFileObj.content,
      allFiles: workspaceFiles,
      workspaceAssets,
      appRoot: project.appRoot || "",
    });

    if (bundled.serverOnlyIssues.length > 0) {
      return {
        project,
        mode: "site",
        compileError: {
          title: "Unsupported Server-Only Dependency",
          message:
            "This project imports server-only modules that cannot run inside the isolated browser preview:\n\n" +
            bundled.serverOnlyIssues.join("\n"),
          loc: null,
        },
        missingAssets: Array.from(missingAssets),
        html: "",
      };
    }

    if (bundled.unresolvedLocalImports.length > 0) {
      return {
        project,
        mode: "site",
        compileError: {
          title: "Unresolved Local Import(s)",
          message:
            "Could not find the following imported files in the workspace:\n\n" +
            bundled.unresolvedLocalImports.join("\n"),
          loc: null,
        },
        missingAssets: Array.from(missingAssets),
        html: "",
      };
    }

    for (const m of bundled.missingAssets) {
      missingAssets.add(m);
    }

    const useTailwind =
      tailwindMode === "on" ||
      (tailwindMode === "auto" &&
        (project.hasTailwind || detectNeedsTailwind(entryFileObj.content, workspaceFiles)));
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
  #preview-root, #root {
    min-height: 100vh;
    width: 100%;
  }
</style>`;

    const imports = buildImportMapWithShims(
      bundled.entryUrl,
      bundled.extraImports,
      bundled.reactMajor
    );
    const importMapJson = JSON.stringify({ imports }, null, 2);
    const rootDivId = bundled.isMountEntry ? "root" : "preview-root";

    return {
      project,
      mode: "site",
      compileError: null,
      missingAssets: Array.from(missingAssets),
      html: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  ${tailwindTag}
  ${globalCssBlocks.length > 0 ? `<style>${globalCssBlocks.join("\n")}</style>` : ""}
  ${bundled.css ? `<style>${bundled.css}</style>` : ""}
  ${baseResetStyle}
  ${buildRuntimeHelpersScript(bundled.assetMap, routeEntry.route)}
  <script type="importmap">
${importMapJson}
  </script>
</head>
<body>
  <div id="${rootDivId}"></div>
  ${buildReactMountScript({ isMountEntry: bundled.isMountEntry })}
</body>
</html>`,
    };
  } catch (err) {
    return {
      project,
      mode: "site",
      compileError: {
        title: "Compilation Error",
        message: `Failed to compile ${routeEntry.path}: ${err?.message || "Unknown error"}`,
        loc: err?.loc || null,
      },
      missingAssets: Array.from(missingAssets),
      html: "",
    };
  }
}
