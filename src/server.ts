// Entry point: connects the storage (PostgreSQL with DATABASE_URL, memory otherwise) and
// starts the HTTP server. Everything else is in app.ts.
import { createApp } from './app.ts';
import { flushWrites } from './db/persistence.ts';
import { connectDatabase, startStorage } from './db/setup.ts';
import { mailConfigured } from './services/mail.service.ts';

const port = Number(process.env.PORT ?? 3000);

// With a database that can't be reached the server doesn't start: it would lose every change.
const store = await connectDatabase().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
if (store) {
  await startStorage(store);
  console.log('Datos guardados en PostgreSQL (DATABASE_URL).');
} else {
  console.log('Sin DATABASE_URL: los datos viven en memoria y se pierden al reiniciar.');
}

if (!mailConfigured()) {
  console.log(
    'Sin RESEND_API_KEY: los correos (confirmar cuenta, cambiar contraseña) no se envían; sus enlaces salen en esta consola.',
  );
}

// Express 5 passes listen errors (e.g. port already in use) to this callback.
const server = createApp().listen(port, (error) => {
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

// On stop (Ctrl+C, the host restarting it): the pending writes are finished first.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close();
    void flushWrites()
      .then(() => store?.close())
      .finally(() => process.exit(0));
  });
}
