import type { NextConfig } from "next";

// Static export: the local HiveLink daemon serves these files on 127.0.0.1.
// There is no Next.js server at runtime; all data comes from the daemon's /api.
const config: NextConfig = {
  output: "export",
  images: { unoptimized: true },
  devIndicators: false,
  poweredByHeader: false,
  reactStrictMode: true,
};

export default config;
