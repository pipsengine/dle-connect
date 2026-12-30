import type {NextConfig} from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  experimental: {
    externalDir: true,
    // Middleware clones bodies; keep this above payment/HR/procurement base64 uploads (8 x 8 MB files).
    middlewareClientMaxBodySize: '100mb',
  },
  // Keep SQL/native deps out of the webpack graph (instrumentation + server routes).
  serverExternalPackages: [
    'mssql',
    'tedious',
    'tarn',
    'js-md4',
    'native-duplexpair',
    'mysql2',
    'xlsx',
    '@google/genai',
  ],
  // Starts the DLE backup scheduler via apps/dashboard/instrumentation.ts
  // (Next.js loads instrumentation automatically when this file is present).
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  // Allow access to remote image placeholder.
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**', // This allows any path under the hostname
      },
    ],
  },
  output: 'standalone',
  // Windows returns EPERM when the file tracer readlinks Git pack files.
  outputFileTracingExcludes: {
    '*': ['**/.git/**', 'F:/Backups/**', 'F:/Recovery/**', 'F:\\Backups\\**', 'F:\\Recovery\\**'],
  },
  transpilePackages: ['motion', 'motion-dom'],
  webpack: (config, {dev}) => {
    // HMR is disabled in AI Studio via DISABLE_HMR env var.
    // Do not modify—file watching is disabled to prevent flickering during agent edits.
    if (dev && process.env.DISABLE_HMR === 'true') {
      config.watchOptions = {
        ignored: /.*/,
      };
    }
    const externals = config.externals || [];
    config.externals = Array.isArray(externals) ? [...externals, 'xlsx', '@google/genai'] : [externals, 'xlsx', '@google/genai'];
    return config;
  },
};

export default nextConfig;
