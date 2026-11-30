import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { TerminalDb, requestPersistentStorage } from './local-db.ts'
import { dexieTerminalStore } from './outbox.ts'

const db = new TerminalDb()
const store = dexieTerminalStore(db)

/** Placeholder counter shell: shows connectivity, durable-storage and outbox status (spec §11.5). */
function App() {
  const [online, setOnline] = useState(navigator.onLine)
  const [persistent, setPersistent] = useState<boolean | null>(null)
  const [pending, setPending] = useState(0)

  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    requestPersistentStorage().then(setPersistent)
    store.counts().then((c) => setPending(c.pending))
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])

  return (
    <main style={{ fontFamily: 'system-ui', padding: 24 }}>
      <h1>Hola POS</h1>
      <p>{online ? 'Online' : 'Offline · local queue safe'} · {pending} pending</p>
      {persistent === false && <p role="alert">Durable storage was not granted. Install the app before selling offline.</p>}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
