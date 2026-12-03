import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'

// Load application styles without delaying the first paint of the inline splash.
import('./index.css').then(() => {
  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}).catch((error) => {
  console.error(error)
  window.dispatchEvent(new Event('kkc:startup-error'))
})
