// Express app: middleware, routes and error handling (no listen, so it can be tested).
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import { unitOfWork } from './db/context.ts';
import type { Database } from './db/database.ts';
import { HttpError } from './httpError.ts';
import { apiRouter } from './routes/index.ts';

/**
 * CORS for the frontend, which runs on another origin (another port in development, another
 * domain in production). Allowed origins come from CORS_ORIGINS, comma separated.
 */
function cors(allowed: string[]): RequestHandler {
  return (request, response, next) => {
    const origin = request.headers.origin;
    if (origin && allowed.includes(origin)) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
      response.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (request.method === 'OPTIONS') {
      response.sendStatus(204);
      return;
    }
    next();
  };
}

/** The app on a database (already migrated and prepared: db/setup.ts). */
export function createApp(db: Database) {
  const app = express();
  const origins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  // Behind a proxy (the host's load balancer), the client's IP comes in X-Forwarded-For:
  // TRUST_PROXY=1 trusts one proxy (needed for the attempt limits to count per client).
  const proxies = Number(process.env.TRUST_PROXY ?? 0);
  if (Number.isInteger(proxies) && proxies > 0) app.set('trust proxy', proxies);

  app.use(cors(origins));
  app.use(express.json());

  // Each request runs in a transaction; its answer goes out once its changes are committed
  // (db/context.ts).
  app.use('/api', unitOfWork(db), apiRouter);

  app.use((_request, response) => {
    response.status(404).json({ error: 'Ruta no encontrada.' });
  });

  const handleError: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    if (error instanceof HttpError) {
      response
        .status(error.status)
        .json({ error: error.message, details: error.details, code: error.code });
      return;
    }
    if (error instanceof SyntaxError) {
      response.status(400).json({ error: 'El cuerpo de la petición no es JSON válido.' });
      return;
    }
    console.error(error);
    response.status(500).json({ error: 'Error interno del servidor.' });
  };
  app.use(handleError);

  return app;
}
