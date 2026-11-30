import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { t } from './i18n.ts'

/** Placeholder back-office shell. Screens are built module by module (see docs/backlog). */
function App() {
  const [api, setApi] = useState('…')
  useEffect(() => {
    fetch('/health')
      .then((r) => r.json())
      .then((b: { status: string }) => setApi(b.status))
      .catch(() => setApi('unreachable'))
  }, [])
  return (
    <main style={{ fontFamily: 'system-ui', padding: 24 }}>
      <h1>{t('appName')}</h1>
      <p>{t('backOffice')}</p>
      <p>
        {t('apiStatus')}: {api}
      </p>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
