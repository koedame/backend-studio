import { build, context } from "esbuild";

const watch = process.argv.includes("--watch");
const production = process.argv.includes("--production");

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  sourcemap: !production,
  minify: production,
  logLevel: "info",
};

// Extension host code (Node, vscode is provided by the runtime).
const extensionConfig = {
  ...common,
  entryPoints: ["src/extension.ts"],
  outfile: "dist/extension.js",
  platform: "node",
  format: "cjs",
  target: "node18",
  // vscode is provided by the host; pg's optional native/edge backends are not
  // used. ssh2's optional native crypto accelerators (.node addons / cpu-features)
  // are left external — ssh2 falls back to pure JS when they're absent.
  external: ["vscode", "pg-native", "cloudflare:sockets", "cpu-features", "*.node"],
  // Matches the webview flag: dev builds relax the webview CSP for react-grab.
  define: { __DEV__: production ? "false" : "true" },
};

// Webview UI (runs in the browser sandbox).
const webviewConfig = {
  ...common,
  entryPoints: ["webview/index.tsx"],
  outfile: "dist/webview.js",
  platform: "browser",
  format: "iife",
  target: "es2022",
  loader: { ".css": "css" },
  define: {
    "process.env.NODE_ENV": production ? '"production"' : '"development"',
    // Dev-only tooling (e.g. react-grab) is guarded by __DEV__ so production
    // builds dead-code-eliminate it out of the bundle entirely.
    __DEV__: production ? "false" : "true",
  },
};

if (watch) {
  const ctxs = await Promise.all([context(extensionConfig), context(webviewConfig)]);
  await Promise.all(ctxs.map((c) => c.watch()));
  console.log("[backend-studio] watching…");
} else {
  await Promise.all([build(extensionConfig), build(webviewConfig)]);
}
