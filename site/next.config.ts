import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  // The repo root has its own lockfile; keep Next scoped to this folder.
  turbopack: { root: import.meta.dirname },
};

export default config;
