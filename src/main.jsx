import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import AdminApp from './AdminApp.jsx'
import { NotificationProvider } from './components/NotificationProvider.jsx'

const CurrentApp = window.location.pathname.startsWith('/admin')
  ? AdminApp
  : App

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <NotificationProvider>
      <CurrentApp />
    </NotificationProvider>
  </StrictMode>,
)
