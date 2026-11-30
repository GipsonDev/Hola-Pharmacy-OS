import { buildApp } from './app.ts'
import { inMemorySyncStore } from './modules/sync/store.ts'

// TODO(phase-1): replace the in-memory store with the Postgres repository and real authentication.
const app = buildApp({
  sync: {
    store: inMemorySyncStore(),
    authenticate: async () => null,
  },
})

const port = Number(process.env.API_PORT ?? 3001)
await app.listen({ port, host: '0.0.0.0' })
