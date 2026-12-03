import {
  Link,
  Outlet,
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  notFound,
} from "@tanstack/react-router";
import { App } from "./App";
import styles from "./App.module.css";

function NotFound() {
  return (
    <main className={styles.routeNotice}>
      <h1>Page not found</h1>
      <p>Check the chat link or start a new chat.</p>
      <Link to="/">Start a chat</Link>
    </main>
  );
}

function Layout() {
  return (
    <>
      <App />
      <Outlet />
    </>
  );
}

const rootRoute = createRootRoute({
  component: Outlet,
  notFoundComponent: NotFound,
});
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_app",
  component: Layout,
});
const homeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: () => null,
});
const chatRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/chat/$capability",
  beforeLoad: ({ params }) => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(params.capability)) {
      throw notFound({ routeId: "__root__" });
    }
  },
  component: () => null,
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    appRoute.addChildren([homeRoute, chatRoute]),
  ]),
  // Keep bearer capabilities in fragments, outside page-request URLs and referrers.
  history: createHashHistory(),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
