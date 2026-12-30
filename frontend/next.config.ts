import type { NextConfig } from "next";

const cloudflareBuild = process.env.CLOUDFLARE_BUILD === "1";
const apiUrl = cloudflareBuild ? URL.parse(process.env.NEXT_PUBLIC_API_URL ?? "") : null;

if (cloudflareBuild && (!apiUrl || apiUrl.protocol !== "https:" || apiUrl.href !== `${apiUrl.origin}/`)) {
  throw new Error("Set NEXT_PUBLIC_API_URL to your deployed API's public HTTPS origin (for example, https://your-api.onrender.com) before building for Cloudflare.");
}

const nextConfig: NextConfig = {
  experimental: { useTypeScriptCli: false },
  ...(apiUrl && { output: "export", env: { NEXT_PUBLIC_API_URL: apiUrl.origin } }),
};

export default nextConfig;
