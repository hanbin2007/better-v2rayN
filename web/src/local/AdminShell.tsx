import { ChevronLeft, ChevronRight, Menu as MenuIcon } from "@mui/icons-material";
import {
  AppBar,
  Box,
  CssBaseline,
  Divider,
  Drawer,
  IconButton,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Toolbar,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { Fragment, ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import LanguageSwitcher from "../component/Common/LanguageSwitcher.tsx";
import DarkThemeSwitcher from "../component/Frame/NavBar/DarkThemeSwitcher.tsx";
import BoxMultipleFilled from "../component/Icons/BoxMultipleFilled.tsx";
import Earth from "../component/Icons/Earth.tsx";
import HomeIcon from "../component/Icons/Home.tsx";
import OpenFilled from "../component/Icons/OpenFilled.tsx";
import Pulse from "../component/Icons/Pulse.tsx";
import Setting from "../component/Icons/Setting.tsx";
import LiveSpeedBar from "./components/LiveSpeedBar.tsx";
import { DetailDrawerProvider } from "./components/DetailDrawer.tsx";
import { LOCAL_SITE_TITLE } from "./siteConfig.ts";

const DRAWER_WIDTH = 256;
/** Collapsed sidebar width (icon-only rail). */
const RAIL_WIDTH = 64;
/** localStorage key persisting the collapsed state across reloads. */
const COLLAPSE_KEY = "bv.sidebarCollapsed";

interface NavItem {
  /** i18n key under the `dashboard` namespace. */
  labelKey: string;
  path: string;
  icon: ReactNode;
}

const navItems: NavItem[] = [
  { labelKey: "local.nav.overview", path: "/overview", icon: <HomeIcon /> },
  { labelKey: "local.nav.live", path: "/live", icon: <Pulse /> },
  { labelKey: "local.nav.geo", path: "/geo", icon: <Earth /> },
  { labelKey: "local.nav.apps", path: "/apps", icon: <BoxMultipleFilled /> },
  { labelKey: "local.nav.destinations", path: "/destinations", icon: <OpenFilled /> },
  { labelKey: "local.nav.settings", path: "/settings", icon: <Setting /> },
];

/**
 * Local admin shell.
 *
 * A trimmed, backend-independent replacement for Cloudreve's `AutoNavbarFrame`.
 * It reuses the forked MUI theme (provided by the router root `App`), the
 * shared theme-aware containers and the upstream dark-mode / language
 * switchers, but avoids the upstream business frame which is tightly coupled to
 * an authenticated session and the live backend.
 *
 * On desktop the sidebar is a permanent drawer; on mobile it collapses into a
 * temporary drawer toggled from a hamburger in the app bar.
 */
const AdminShell = () => {
  const theme = useTheme();
  const { t } = useTranslation("dashboard");
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(COLLAPSE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggleCollapsed = () =>
    setCollapsed((v) => {
      const next = !v;
      try {
        localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0");
      } catch {
        /* ignore (private mode / disabled storage) */
      }
      return next;
    });
  // The permanent drawer collapses to an icon rail; the mobile drawer is always full.
  const drawerW = collapsed ? RAIL_WIDTH : DRAWER_WIDTH;

  const onNavigate = (path: string) => {
    navigate(path);
    setMobileOpen(false);
  };

  /** Nav list. `isRail` → icons only, label moved to a hover tooltip. */
  const renderNav = (isRail: boolean) => (
    <Box sx={{ overflow: "auto", overflowX: "hidden", px: isRail ? 0.5 : 1, py: 2 }}>
      <List>
        {navItems.map((item) => {
          const selected = location.pathname.startsWith(item.path);
          const button = (
            <ListItemButton
              selected={selected}
              onClick={() => onNavigate(item.path)}
              sx={{ mb: 0.5, borderRadius: 1, justifyContent: isRail ? "center" : "flex-start", px: isRail ? 1.5 : 2 }}
            >
              <ListItemIcon
                sx={{ minWidth: isRail ? 0 : 40, justifyContent: "center", color: selected ? "primary.main" : "inherit" }}
              >
                {item.icon}
              </ListItemIcon>
              {!isRail && <ListItemText primary={t(item.labelKey)} />}
            </ListItemButton>
          );
          return isRail ? (
            <Tooltip key={item.path} title={t(item.labelKey)} placement="right">
              {button}
            </Tooltip>
          ) : (
            <Fragment key={item.path}>{button}</Fragment>
          );
        })}
      </List>
    </Box>
  );

  return (
    <DetailDrawerProvider>
    <Box
      sx={{
        display: "flex",
        height: "100dvh",
        overflow: "hidden",
        bgcolor: (tm) => (tm.palette.mode === "light" ? tm.palette.grey[100] : tm.palette.grey[900]),
      }}
    >
      <CssBaseline />
      <AppBar
        position="fixed"
        color="default"
        elevation={0}
        sx={{
          zIndex: (tm) => tm.zIndex.drawer + 1,
          borderBottom: (tm) => `1px solid ${tm.palette.divider}`,
          bgcolor: "background.paper",
        }}
      >
        <Toolbar>
          {isMobile && (
            <IconButton edge="start" onClick={() => setMobileOpen((v) => !v)} sx={{ mr: 1 }} aria-label="menu">
              <MenuIcon />
            </IconButton>
          )}
          <Typography variant="h6" noWrap fontWeight={600} sx={{ fontSize: { xs: "1rem", sm: "1.25rem" }, minWidth: 0 }}>
            {LOCAL_SITE_TITLE}
          </Typography>
          <Box sx={{ flexGrow: 1 }} />
          <Box sx={{ mr: 1 }}>
            <LiveSpeedBar />
          </Box>
          <DarkThemeSwitcher />
          <LanguageSwitcher />
        </Toolbar>
      </AppBar>

      {isMobile ? (
        <Drawer
          variant="temporary"
          open={mobileOpen}
          onClose={() => setMobileOpen(false)}
          ModalProps={{ keepMounted: true }}
          sx={{
            "& .MuiDrawer-paper": {
              width: DRAWER_WIDTH,
              boxSizing: "border-box",
              bgcolor: "background.paper",
            },
          }}
        >
          <Toolbar />
          <Divider />
          {renderNav(false)}
        </Drawer>
      ) : (
        <Drawer
          variant="permanent"
          sx={{
            width: drawerW,
            flexShrink: 0,
            "& .MuiDrawer-paper": {
              width: drawerW,
              boxSizing: "border-box",
              borderRight: (tm) => `1px solid ${tm.palette.divider}`,
              bgcolor: "background.paper",
              overflowX: "hidden",
              transition: (tm) =>
                tm.transitions.create("width", { duration: tm.transitions.duration.shorter }),
            },
          }}
        >
          <Toolbar />
          <Divider />
          <Box sx={{ display: "flex", justifyContent: collapsed ? "center" : "flex-end", px: 1, py: 0.5 }}>
            <IconButton size="small" onClick={toggleCollapsed} aria-label="toggle sidebar">
              {collapsed ? <ChevronRight fontSize="small" /> : <ChevronLeft fontSize="small" />}
            </IconButton>
          </Box>
          {renderNav(collapsed)}
        </Drawer>
      )}

      <Box
        component="main"
        sx={{
          flexGrow: 1,
          display: "flex",
          flexDirection: "column",
          px: { xs: 1, md: 3 },
          pt: { xs: 9, sm: 10 },
          pb: 2,
          minWidth: 0,
          minHeight: 0,
          height: "100dvh",
          // Strict flex container: each page's PageContainer is the SINGLE scroll
          // region (no redundant nested scroller). The shell itself never scrolls.
          overflow: "hidden",
        }}
      >
        <Outlet />
      </Box>
    </Box>
    </DetailDrawerProvider>
  );
};

export default AdminShell;
