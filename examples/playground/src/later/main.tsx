import { createRoot } from "react-dom/client";
import { Later } from "./page.tsx";
import "../style.css";

// A page of its own, because the other ones bring the widget along at once.
createRoot(document.getElementById("app")!).render(<Later />);
