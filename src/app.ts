// Express app: middleware, routes and error handling (no listen, so it can be tested).
import compression from 'compression';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import { streamBoard } from './controllers/live.controller.ts';
import { unitOfWork } from './db/context.ts';
import type { Database } from './db/database.ts';
import { HttpError } from './httpError.ts';
import { readLimit } from './middleware/readLimit.ts';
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
      response.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (request.method === 'OPTIONS') {
      response.sendStatus(204);
      return;
    }
    next();
  };
}

/**
 * Largest JSON body accepted: an imported list of players (up to a 2 MB spreadsheet, which
 * can weigh more as JSON) gets 5 MB; anything else, 1 MB (a whole program grid fits).
 */
const IMPORT_BODY_LIMIT = '5mb';
const BODY_LIMIT = '1mb';
const IMPORT_PATH = /\/participantes\/importar\/?$/;
const TOO_LARGE = 'Los datos enviados son demasiado grandes. Si es una lista, impórtala en partes.';

/**
 * Basic protections for an API answering JSON: browsers don't guess another content type
 * (nosniff), nobody frames its answers, and its URLs aren't sent along as referrer.
 */
const securityHeaders: RequestHandler = (_request, response, next) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
  next();
};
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
  // Doesn't announce what the server runs on.
  app.disable('x-powered-by');
  const origins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  // Behind a proxy (the host's load balancer), the client's IP comes in X-Forwarded-For:
  // TRUST_PROXY=1 trusts one proxy (needed for the attempt limits to count per client).
  const proxies = Number(process.env.TRUST_PROXY ?? 0);
  if (Number.isInteger(proxies) && proxies > 0) app.set('trust proxy', proxies);

  app.use(securityHeaders);
  app.use(cors(origins));
  // Answers over 1 KB go compressed (brotli or gzip, as the browser accepts): a whole
  // tournament's view, sent back after every change, weighs ~20 times less.
  const compress: RequestHandler = compression();
  app.use(compress);
  const importBody: RequestHandler = express.json({ limit: IMPORT_BODY_LIMIT });
  const body: RequestHandler = express.json({ limit: BODY_LIMIT });
  app.use((request, response, next) => {
    const parse = IMPORT_PATH.test(request.path) ? importBody : body;
    parse(request, response, next);
  });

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

  // The public reads (the tournament by its link, the scoreboards, their streams): one count per
  // client for all of them. ~2 reads a minute per open page (it refreshes every 30 s), so 600
  // a minute lets some 300 people share one IP (the venue's WiFi).
  const publicReads = readLimit({ max: 600 });

  // A live scoreboard's changes (Transmisión: the overlay, the public page). Open for hours, so
  // outside a request's transaction: each send reads in its own short one.
  app.get('/api/vivo/:code/eventos', publicReads, streamBoard(db));

  // The attempt limits count first, each on its own (routes/limits.routes.ts). Then each request
  // runs in a transaction; its answer goes out once its changes are committed (db/context.ts).
  app.use('/api', limitsRouter(db, publicReads), unitOfWork(db), apiRouter);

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
