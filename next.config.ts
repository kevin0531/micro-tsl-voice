import type { NextConfig } from 'next';

const isGitHubPages = process.env.GITHUB_PAGES === '1';
const basePath = process.env.NEXT_PUBLIC_BASE_PATH?.trim() || '';

const nextConfig: NextConfig = {
  ...(isGitHubPages
    ? {
        output: 'export',
        trailingSlash: true,
        images: { unoptimized: true },
        ...(basePath ? { basePath, assetPrefix: `${basePath}/` } : {}),
      }
    : {
        serverExternalPackages: ['node:sqlite'],
        async headers() {
          return [
            {
              source: '/(.*)',
              headers: [
                {
                  key: 'Permissions-Policy',
                  value: 'camera=(self), microphone=()',
                },
                {
                  key: 'X-Content-Type-Options',
                  value: 'nosniff',
                },
                {
                  key: 'X-Frame-Options',
                  value: 'DENY',
                },
                {
                  key: 'Referrer-Policy',
                  value: 'strict-origin-when-cross-origin',
                },
                {
                  key: 'X-XSS-Protection',
                  value: '0',
                },
              ],
            },
          ];
        },
      }),
};

export default nextConfig;
