import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "@fontsource-variable/geist"
import "@fontsource-variable/geist-mono"
import "@xyflow/react/dist/base.css"
import "./styles.css"
import { App } from "./App"

// Before the first paint, so the page never flashes the other theme.
document.documentElement.dataset.theme = localStorage.getItem("gitint.theme") === "light" ? "light" : "dark"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
