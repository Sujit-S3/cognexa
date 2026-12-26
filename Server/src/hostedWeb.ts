import fs from 'node:fs'
import path from 'node:path'
import express, { type Application, type Request, type Response, type NextFunction } from 'express'

const webRoutes = [
  /^\/$/,
  /^\/catalog\/?$/,
  /^\/courses\/[^/]+(?:\/learn\/[^/]+)?\/?$/,
  /^\/certificates\/verify\/[^/]+\/?$/,
  /^\/invitations\/[^/]+\/?$/,
  /^\/auth\/(?:login|register|forgot|reset\/[^/]+)\/?$/,
  /^\/dashboard\/?$/,
  /^\/instructor(?:\/courses\/[^/]+\/(?:edit|submissions))?\/?$/,
  /^\/assessments\/(?:quizzes|assignments)\/[^/]+\/[^/]+\/?$/,
  /^\/organizations(?:\/[^/]+)?\/?$/,
  /^\/(?:ai|admin)\/?$/,
]

const publicAssets = [
  '/favicon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icons.svg',
  '/manifest.webmanifest',
  '/og.png',
  '/sw.js',
]

export function mountHostedWeb(app: Application, directory: string, clientUrl: string): void {
  const root = path.resolve(directory)
  const url = new URL(clientUrl)
  if (url.origin !== clientUrl.replace(/\/$/, '') || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('CLIENT_URL must be an origin without a path for the hosted web application')
  }
  const index = fs
    .readFileSync(path.join(root, 'index.html'), 'utf8')
    .replaceAll('https://cognexa.app', url.origin)

  const webHeaders = (_req: Request, res: Response, next: NextFunction): void => {
    // Match the existing nginx web CSP, without changing the API security middleware.
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self' https:; form-action 'self'; upgrade-insecure-requests",
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'X-Frame-Options': 'DENY',
      'X-Robots-Tag': 'noindex, nofollow',
      'Cache-Control': 'no-store',
    })
    next()
  }

  app.get('/robots.txt', webHeaders, (_req, res) =>
    res.type('text/plain').send('User-agent: *\nDisallow: /\n')
  )
  app.get('/sitemap.xml', webHeaders, (_req, res) => res.sendStatus(404))
  app.use(
    '/assets',
    webHeaders,
    express.static(path.join(root, 'assets'), {
      index: false,
      dotfiles: 'deny',
      fallthrough: true,
      immutable: true,
      maxAge: '1y',
      setHeaders: (res) => res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'),
    }),
    (_req, res) => res.sendStatus(404)
  )
  for (const asset of publicAssets) {
    app.get(asset, webHeaders, (_req, res) => res.sendFile(path.join(root, asset.slice(1))))
  }
  app.get(webRoutes, (req, res, next) => {
    if (req.path !== '/' && !req.get('accept')?.includes('text/html')) {
      next()
      return
    }
    webHeaders(req, res, () => res.type('html').send(index))
  })
}
