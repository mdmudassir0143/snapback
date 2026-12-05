import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

// Static export: the site is plain files and reads chains straight from the browser (no server, no API routes).
const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  turbopack: {
    root: dirname(fileURLToPath(import.meta.url)),
    // Wallet connectors run only in the browser. Base Account's Node build pulls an optional server SDK into the
    // prerender bundle, so resolve it to its browser build everywhere.
    resolveAlias: { "@base-org/account": "./node_modules/@base-org/account/dist/index.js" },
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
};

export default nextConfig;
