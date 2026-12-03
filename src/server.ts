// Entry point: connects to PostgreSQL (DATABASE_URL), prepares the data and starts the HTTP
// server. Everything else is in app.ts.
import { createApp } from './app.ts';
import { openDatabase, prepareData, startHourlyCleanup } from './db/setup.ts';
import { mailConfigured } from './services/mail.service.ts';

const port = Number(process.env.PORT ?? 3000);

// Without a database the server doesn't start: there is nowhere to keep the data.
const db = await openDatabase().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
await prepareData(db);
console.log('Datos guardados en PostgreSQL (DATABASE_URL).');

// Expired sessions and email links don't pile up while the server runs for weeks.
startHourlyCleanup(db);

if (!mailConfigured()) {
  console.log(
    'Sin RESEND_API_KEY: los correos (confirmar cuenta, cambiar contraseña) no se envían; sus enlaces salen en esta consola.',
  );
}

// Express 5 passes listen errors (e.g. port already in use) to this callback.
const server = createApp(db).listen(port, (error) => {
  if (error) {
    const inUse = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
    console.error(
      inUse
        ? `El puerto ${String(port)} ya está en uso: cierra el otro proceso o cambia PORT en backend/.env.`
        : error,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`API escuchando en http://localhost:${String(port)}/api`);
});

// On stop (Ctrl+C, the host restarting it): the requests under way finish, then it closes.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => {
      void db.close().finally(() => process.exit(0));
    });
  });
}
