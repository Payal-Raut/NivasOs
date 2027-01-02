/**
 * NivasOS Main HTTP Server Entry Point
 * ---------------------------------------------------------------------------
 * Clean, modular router connecting SQLite storage (`db-router.mjs`) with:
 *   - Public flat search, Google Maps info, AI meter OCR & media routes
 *   - Password/PIN/Join-Code & optional OTP authentication
 *   - Operator routes (setup, inquiries, linking — ZERO Owner financial access)
 *   - Owner, Resident, Watchman, and Locked PDF Receipt routes
 */
import './env.mjs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasDefaultDevSecrets } from './crypto.mjs';
import { initStorage } from './db-router.mjs';
import {
  getAuthSession,
  isProductionMode,
  sendJson,
  serveStatic
} from './http-utils.mjs';
import { handleAuthRoutes } from './routes/auth.routes.mjs';
import { handlePublicRoutes, handleReceiptRoutes } from './routes/public.routes.mjs';
import { handleOperatorRoutes } from './routes/operator.routes.mjs';
import { handleOwnerRoutes } from './routes/owner.routes.mjs';
import { handleResidentRoutes } from './routes/resident.routes.mjs';
import { handleWatchmanRoutes } from './routes/watchman.routes.mjs';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3080);

/** Dispatches incoming `/api/*` requests through focused role route modules. */
async function handleApi(req, res, urlPath, searchParams = new URLSearchParams()) {
  try {
    if (await handlePublicRoutes(req, res, urlPath, searchParams)) return;
    if (await handleAuthRoutes(req, res, urlPath)) return;

    // All routes below require an active verified JWT session
    const session = getAuthSession(req);
    if (!session) {
      return sendJson(res, 401, { error: 'Authentication required.' });
    }

    if (await handleOperatorRoutes(req, res, urlPath, session)) return;
    if (await handleOwnerRoutes(req, res, urlPath, searchParams, session)) return;
    if (await handleResidentRoutes(req, res, urlPath, session)) return;
    if (await handleWatchmanRoutes(req, res, urlPath, session)) return;
    if (await handleReceiptRoutes(req, res, urlPath, session)) return;

    return sendJson(res, 404, { error: 'API route not found.' });
  } catch (err) {
    return sendJson(res, 500, { error: err.message || 'Internal server error.' });
  }
}

/** Creates the HTTP server and ensures SQLite databases are ready. */
export function createAppServer() {
  initStorage();
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      return handleApi(req, res, url.pathname, url.searchParams);
    }
    return serveStatic(res, url.pathname);
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (isProductionMode() && hasDefaultDevSecrets()) {
    console.error('[FATAL] Refusing production start with default dev secrets.');
    process.exit(1);
  }
  const server = createAppServer();
  server.listen(PORT, HOST, () => {
    console.log(`NivasOS SQLite Server listening at http://${HOST}:${PORT}`);
  });

  const shutdown = (signal) => {
    console.log(`\nReceived ${signal}, shutting down NivasOS cleanly...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
