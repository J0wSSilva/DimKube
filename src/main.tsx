import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource/open-sans/latin-400.css";
import "@fontsource/open-sans/latin-500.css";
import "@fontsource/open-sans/latin-600.css";
import "@fontsource/open-sans/latin-700.css";
import "./styles/tokens.css";
import App from "./App";
import { applyTheme } from "./lib/theme";
import { DEFAULT_DENSITY, applyDensity } from "./lib/density";

// The dark theme from the first paint (the default); the saved choice replaces it when the preferences load.
applyTheme("dark");
// The default density (rows of 30 px) from the first paint too, so a saved choice moves nothing but its own change.
applyDensity(DEFAULT_DENSITY);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
