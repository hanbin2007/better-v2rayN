import { createBrowserRouter, Navigate } from "react-router-dom";
import { App } from "../App.tsx";
import ErrorBoundary from "../component/Common/ErrorBoundary.tsx";
import AdminShell from "../local/AdminShell.tsx";
import Apps from "../local/pages/Apps.tsx";
import Destinations from "../local/pages/Destinations.tsx";
import Geo from "../local/pages/Geo.tsx";
import Live from "../local/pages/Live.tsx";
import Overview from "../local/pages/Overview.tsx";
import Settings from "../local/pages/Settings.tsx";

/**
 * LOCAL ROUTER (fork of Cloudreve's frontend).
 *
 * The upstream router mounts the full Cloudreve experience (login/session
 * intro, file manager, and the backend-driven admin dashboard) behind an
 * authenticated session. For our local admin shell we replace it with a
 * trimmed tree:
 *
 *   - `App` stays as the theme/CssBaseline/Outlet root (forked MUI theme).
 *   - `AdminShell` provides a backend-independent admin layout (nav + frame).
 *   - Four placeholder routes mount inside the shell.
 *   - `/` redirects to `/overview`.
 *
 * The upstream business components remain in the source tree but are now
 * unreachable (no routes reference them), which keeps the build green while
 * the local backend is being built out.
 */
export const router = createBrowserRouter([
  {
    path: "/",
    errorElement: <ErrorBoundary />,
    element: <App />,
    children: [
      {
        path: "/",
        element: <AdminShell />,
        children: [
          { index: true, element: <Navigate to="/overview" replace /> },
          { path: "overview", element: <Overview /> },
          { path: "live", element: <Live /> },
          { path: "geo", element: <Geo /> },
          { path: "apps", element: <Apps /> },
          { path: "destinations", element: <Destinations /> },
          { path: "settings", element: <Settings /> },
          { path: "*", element: <Navigate to="/overview" replace /> },
        ],
      },
    ],
  },
]);
