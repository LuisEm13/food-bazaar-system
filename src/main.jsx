import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import { getLocale } from './localization/language'

document.documentElement.lang = getLocale()

// Keep an external font outage from rejecting the application's stylesheet load.
const fonts = document.createElement('link')
fonts.rel = 'stylesheet'
fonts.href = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Poppins:wght@500;600;700;800&display=swap'
document.head.append(fonts)

// Load application styles without delaying the first paint of the inline splash.
import('./index.css').then(() => {
  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <ErrorBoundary><App /></ErrorBoundary>
    </StrictMode>,
  )
}).catch((error) => {
  console.error(error)
  window.dispatchEvent(new Event('kkc:startup-error'))
})
