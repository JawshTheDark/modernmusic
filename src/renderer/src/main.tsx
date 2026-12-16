import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Mini } from './components/Mini'
import './styles.css'

// Lets the stylesheet adapt to how each system draws its window buttons.
document.documentElement.classList.add('platform-' + window.api.platform)

createRoot(document.getElementById('root') as HTMLElement).render(location.search === '?mini' ? <Mini /> : <App />)
