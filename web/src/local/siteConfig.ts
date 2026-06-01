import { SiteConfig } from "../api/site.ts";

/**
 * Local default site configuration.
 *
 * The upstream Cloudreve frontend fetches its site configuration from the
 * backend (`updateSiteConfig` -> `getSiteConfig("basic")`) before rendering.
 * For our local admin shell we do not depend on the Cloudreve backend, so we
 * provide a static default that is good enough to bootstrap the MUI theme,
 * page titles and the admin layout without any network round-trip.
 *
 * The values here intentionally mirror only the fields actually consumed by
 * the components we keep (theme generation in `App.tsx`, document title in
 * `PageTitle.tsx`, etc.). Everything else stays at its slice default.
 */
export const LOCAL_SITE_TITLE = "better-v2rayN";

export const localBasicSiteConfig: SiteConfig = {
  instance_id: "local",
  title: LOCAL_SITE_TITLE,
  themes: JSON.stringify({
    default: {
      light: {
        palette: {
          primary: { main: "#1976d2" },
        },
      },
      dark: {
        palette: {
          primary: { main: "#90caf9" },
        },
      },
    },
  }),
  default_theme: "default",
  register_enabled: false,
  login_captcha: false,
  authn: false,
};
