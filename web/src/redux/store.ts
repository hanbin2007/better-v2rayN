import { Action, configureStore } from "@reduxjs/toolkit";
import { ThunkAction } from "redux-thunk";
import { localBasicSiteConfig } from "../local/siteConfig.ts";
import fileManagerSliceReducer from "./fileManagerSlice.ts";
import globalStateSliceReducer from "./globalStateSlice";
import { applySetting } from "./siteConfigSlice";
import siteConfigSliceReducer from "./siteConfigSlice";

export const store = configureStore({
  reducer: {
    siteConfig: siteConfigSliceReducer,
    globalState: globalStateSliceReducer,
    fileManager: fileManagerSliceReducer,
  },
  devTools: process.env.NODE_ENV !== "production",
});

// LOCAL BOOTSTRAP: the upstream Cloudreve frontend dispatches
// `updateSiteConfig()` here, which fetches the site configuration from the
// Cloudreve backend before the UI can render. Our local admin shell does not
// depend on that backend, so we seed a static default config synchronously.
// This also bypasses the login/auth gate: the admin shell mounts directly
// without requiring a logged-in session.
store.dispatch(applySetting({ section: "basic", config: localBasicSiteConfig }));

export type AppDispatch = typeof store.dispatch;
export type RootState = ReturnType<typeof store.getState>;
export type AppThunk<ReturnType = void> = ThunkAction<ReturnType, RootState, unknown, Action<string>>;
