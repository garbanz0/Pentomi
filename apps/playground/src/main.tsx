import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Player } from './Player'
import '@fontsource-variable/dm-sans'
import '@fontsource-variable/newsreader'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Player />
  </StrictMode>,
)
