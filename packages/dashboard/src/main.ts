import { createApp } from 'vue'
// The fonts are bundled by Vite, so the dashboard loads nothing from another origin.
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import './styles/app.css'
import App from './App.vue'
import { createAppRouter } from './router'
import { watchSystemTheme } from './theme'

watchSystemTheme()
createApp(App).use(createAppRouter()).mount('#app')
