// Express app: middleware, routes and error handling (no listen, so it can be tested).
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import { unitOfWork } from './db/context.ts';
import type { Database } from './db/database.ts';
import { HttpError } from './httpError.ts';
import { apiRouter } from './routes/index.ts';
import { limitsRouter } from './routes/limits.routes.ts';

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

/** Largest JSON body accepted. */
const BODY_LIMIT = '5mb';
const TOO_LARGE =
  'Los datos enviados son demasiado grandes (máximo 5 MB). Si es una lista, impórtala en partes.';
const DATABASE_DOWN = 'La base de datos no responde.';
/** How long the health check waits for the database. */
const HEALTH_TIMEOUT_MS = 5000;

/** The body was over BODY_LIMIT (express.json's error). */
function tooLarge(error: unknown): boolean {
  return (error as { type?: unknown } | null)?.type === 'entity.too.large';
}

/** A query that must answer within HEALTH_TIMEOUT_MS. */
async function checkDatabase(db: Database): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Sin respuesta en ${String(HEALTH_TIMEOUT_MS)} ms`));
    }, HEALTH_TIMEOUT_MS);
  });
  try {
    await Promise.race([db.transaction((sql) => sql.query('SELECT 1')), timeout]);
  } finally {
    clearTimeout(timer);
  }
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
  // An imported list (up to a 2 MB spreadsheet) goes as JSON: it can weigh more than the file.
  app.use(express.json({ limit: BODY_LIMIT }));

  // For the host: ok only if the database answers too (so it restarts or warns when it doesn't).
  app.get('/api/health', (_request, response) => {
    checkDatabase(db).then(
      () => response.json({ status: 'ok', database: 'ok' }),
      (error: unknown) => {
        console.error('La base de datos no responde:', error);
        response.status(503).json({ status: 'error', error: DATABASE_DOWN });
      },
    );
  });

  // The attempt limits count first, each on its own (routes/limits.routes.ts). Then each request
  // runs in a transaction; its answer goes out once its changes are committed (db/context.ts).
  app.use('/api', limitsRouter(db), unitOfWork(db), apiRouter);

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
    if (tooLarge(error)) {
      response.status(413).json({ error: TOO_LARGE });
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
