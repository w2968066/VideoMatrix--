import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import App from './App'
import { createPreparedHandler } from './prepared'

Object.defineProperty(window, 'vmPrepared', { value: createPreparedHandler() })

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
