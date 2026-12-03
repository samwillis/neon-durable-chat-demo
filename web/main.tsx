import React from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "./global.css";
import { RouterProvider } from "@tanstack/react-router";
import { router } from "./router";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RouterProvider router={router} />
  </React.StrictMode>,
);
