// Loads .env for local development. The values are read from process.env at run time.
// They used to be inlined into the built files with webpack's EnvironmentPlugin, which wrote
// secrets such as JWT_SECRET into the build output and froze them at build time.
require('dotenv').config({ path: "./.env" });

/** @type {import('next').NextConfig} */
const nextConfig = {
  trailingSlash: true,

  // Do not announce the framework.
  poweredByHeader: false,

  // The lint config used to fail to load, so lint never ran during builds. It now runs and reports
  // existing errors; keep them from blocking the build until they are cleaned up (npm run lint).
  eslint: { ignoreDuringBuilds: true },

  // Security headers on every response.
  //
  // The enforced Content-Security-Policy only holds the directives that cannot break a page here:
  // no framing, no plugins, no <base> tampering, forms may only post to this site.
  //
  // The full policy is sent as Report-Only first. It was written from a read of the code (no
  // external scripts, one Google Fonts stylesheet, no iframes, same-origin fetches, model files
  // loaded from this site, blob: for the quote PDF download) and has not been run in a browser yet.
  // Script and style sources need 'unsafe-inline' because Next.js emits inline bootstrap scripts
  // and the UI uses inline styles; a nonce based policy would be the next step. Watch the browser
  // console on the live site, then move the full policy into the enforced header.
  async headers() {
    const isDev = process.env.NODE_ENV !== "production";
    const fullPolicy = [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      // Images from other hosts (next/image) are fetched by the server through /_next/image.
      "img-src 'self' data: blob:",
      "media-src 'self'",
      "connect-src 'self'",
      "worker-src 'self' blob:",
      "frame-src 'none'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'"
      // frame-ancestors is only honoured in the enforced header above.
    ].join("; ");

    return [{
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'" },
        { key: "Content-Security-Policy-Report-Only", value: fullPolicy },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Strict-Transport-Security", value: "max-age=31536000" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" }
      ]
    }];
  },

  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'cdn.discordapp.com',
        port: '',
        // Anyone can upload to this CDN, so only avatar paths are optimized (the team page uses one).
        pathname: "/avatars/**"
      },
	  {
		protocol: 'https',
		hostname: 'www.authenticatorapi.com',
		port: '',
		pathname: '/**'
	  },
      {
        protocol: 'https',
        hostname: 'static1.campusgroups.com',
        port: '',
        pathname: '/upload/pnw/**'
      },
      {
        protocol: 'https',
        hostname: 'mypnwlife.pnw.edu',
        port: '',
        pathname: '/images/ico/male_user_large.png'
      }
    ]
  }
}

module.exports = nextConfig
