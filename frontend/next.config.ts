import type { NextConfig } from "next";

const cloudflareBuild = process.env.CLOUDFLARE_BUILD === "1";

if (cloudflareBuild && !URL.canParse(process.env.NEXT_PUBLIC_API_URL ?? "")) {
  throw new Error("Set NEXT_PUBLIC_API_URL to the public Render API origin before building for Cloudflare.");
}
if (cloudflareBuild && new URL(process.env.NEXT_PUBLIC_API_URL!).protocol !== "https:") {
  throw new Error("NEXT_PUBLIC_API_URL must use HTTPS for the Cloudflare build.");
}

const nextConfig: NextConfig = {
  experimental: { useTypeScriptCli: false },
  ...(cloudflareBuild && { output: "export" }),
};

export default nextConfig;
