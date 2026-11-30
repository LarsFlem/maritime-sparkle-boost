import { createRoot } from 'react-dom/client'
// Fonts are served from this site instead of Google Fonts: no visitor IP goes to
// Google, and no render-blocking request to another domain.
import '@fontsource/syne/700.css'
import '@fontsource/syne/800.css'
import '@fontsource/barlow/300.css'
import '@fontsource/barlow/400.css'
import '@fontsource/barlow/400-italic.css'
import '@fontsource/barlow/500.css'
import '@fontsource/barlow/600.css'
import App from './App.tsx'
import './index.css'

// The site used hash URLs (/#/pms) until it got real paths (/pms). Keep old shared
// links working, and drop a ".html" the static page files might expose.
{
  const { hash, pathname, search } = window.location;
  if (hash.startsWith("#/")) {
    window.history.replaceState(null, "", hash.slice(1) || "/");
  } else if (pathname.endsWith(".html")) {
    const clean = pathname.replace(/(index)?\.html$/, "");
    window.history.replaceState(null, "", (clean || "/") + search + hash);
  }
}

createRoot(document.getElementById("root")!).render(<App />);
