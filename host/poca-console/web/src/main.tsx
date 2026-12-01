import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import { ConsoleProvider } from "./lib/store";
import { IconoirProvider } from "iconoir-react";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ConsoleProvider>
      <IconoirProvider iconProps={{ strokeWidth: 1.6 }}>
        <App />
      </IconoirProvider>
    </ConsoleProvider>
  </StrictMode>,
);
