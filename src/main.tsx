import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

if (import.meta.env.DEV && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then((regs) => {
    for (const reg of regs) {
      void reg.unregister();
    }
  }).catch(() => {
    // Ignore SW cleanup failures
  });
} else {
  registerSW({
    immediate: false,
    onNeedRefresh() {
      // Never force-reload active editing sessions when returning from background file pickers
    },
  });
}

createRoot(document.getElementById('root')!).render(<App />);
