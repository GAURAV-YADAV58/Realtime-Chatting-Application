// Local development without a PostgreSQL install: PGlite is PostgreSQL compiled to WebAssembly.
// It is served on a TCP port so the app talks to it with the normal `pg` driver, exactly as it
// talks to a real server in production. PGlite has one session, so the pool must hold one connection.
export async function startLocalPostgres({ dir = process.env.PGLITE_DIR || '.pgdata', port = Number(process.env.PGLITE_PORT || 5440) } = {}) {
  const { PGlite } = await import('@electric-sql/pglite');
  const { PGLiteSocketServer } = await import('@electric-sql/pglite-socket');
  const db = await PGlite.create(dir);
  const server = new PGLiteSocketServer({ db, port, host: '127.0.0.1' });
  await server.start();
  return {
    url: `postgres://postgres:postgres@127.0.0.1:${port}/postgres`,
    async stop() {
      await server.stop();
      await db.close();
    },
  };
}
