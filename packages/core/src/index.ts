/**
 * @bv/core public API barrel.
 *
 * Everything the collector and server need to import lives here. Internal-only
 * helpers stay un-exported from their modules.
 */

// Types (Clash wire format, DB rows, API contract, query params).
export * from "./types.js";

// Config + logging.
export {
  loadConfig,
  loadConfigFromEnv,
  parseProxyEndpoints,
  DEFAULT_LS_CLI_PATH,
  type Config,
  type ProxyEndpointConfig,
} from "./config.js";
export { createLogger, rootLogger, type Logger } from "./logger.js";

// Clash client.
export {
  getConnections,
  ping,
  type ClashClientOptions,
} from "./clash/client.js";

// GeoIP (country lookup).
export {
  openGeo,
  lookupCountry,
  resetGeoCache,
  isIpLiteral,
  DEFAULT_GEOIP_DB_PATH,
  type CountryLookup,
} from "./geo.js";

// Pure aggregation.
export {
  basename,
  normalizeAppName,
  isCoreProcess,
  diffConnections,
  toConnectionMap,
  floorToMinute,
  effectiveChain,
  destKey,
  foldToBuckets,
  isDomain,
  classifyDestType,
  isLocalDest,
  type DestType,
} from "./aggregate.js";

// Little Snitch log-traffic CSV parsing.
export {
  parseLsLog,
  parseLsLogLine,
  parseCsvLine,
  rowFromFields,
  isLsHeaderLine,
  lsDateToMs,
  LS_LOG_COLUMNS,
  type LsLogRow,
} from "./lsLog.js";

// Little Snitch pure aggregation (classify / fold / proxy detection).
export {
  classifyLsRow,
  foldLsBuckets,
  pickProxyEndpoints,
  isSingBoxRow,
  isXrayRow,
  isProxyEndpoint,
  type LsCategory,
  type ProxyEndpoint,
  type ClassifyLsOptions,
  type LsRowClass,
  type LsMinuteBucket,
  type FoldLsOptions,
  type PickProxyOptions,
} from "./lsAggregate.js";

// DB schema + client.
export * as schema from "./db/schema.js";
export {
  openDb,
  ensureSchema,
  openAndMigrate,
  type Db,
  type DrizzleDb,
} from "./db/client.js";

// DB queries (writes + reads matching the API contract).
export {
  upsertMinuteBuckets,
  rollupMinuteToHour,
  pruneRetention,
  getSummary,
  listGaps,
  getApps,
  getDests,
  getTimeseries,
  getGeo,
  getInsights,
  upsertDestGeo,
  getKnownGeoDests,
  getHealthBits,
  setLastPoll,
  recordSniffing,
  recordGapStart,
  closeGap,
  getOpenGap,
  getSettings,
  putSettings,
  seedSettingsIfEmpty,
  settingsFromConfig,
} from "./db/queries.js";

// Little Snitch DB schema + client (separate ls_traffic.db).
export * as lsSchema from "./db/lsSchema.js";
export {
  openLsDb,
  openLsDbReadonly,
  ensureLsSchema,
  openAndMigrateLs,
  type LsDb,
  type LsDrizzleDb,
} from "./db/lsClient.js";

// Little Snitch DB queries (writes + reads for the merge layer).
export {
  upsertLsMinuteBuckets,
  rollupLsMinuteToHour,
  pruneLsRetention,
  getLsCategoryTotals,
  getLsAppCategoryTotals,
  getLsCollectorStatus,
  setLsWatermark,
  setLsStreamAlive,
  setLsBackfillDone,
  type LsTimeRange,
  type LsCategoryTotals,
  type LsAppCategoryRow,
  type LsCollectorStatus,
} from "./db/lsQueries.js";

// SOCKS-proxied per-app nettop parsing / dedup / fold (pure).
export {
  SOCKS_PORT,
  parseNettop,
  classifyConn,
  toSocksConnMap,
  diffSocksConns,
  foldSocksBuckets,
  isSocksCoreOwner,
  floorToMinute as floorToMinuteSocks,
  type SocksCategory,
  type NettopConnSample,
  type SocksConnDelta,
  type SocksMinuteBucket,
} from "./socksNettop.js";

// SOCKS-proxied per-app DB schema + client (separate socks_traffic.db).
export * as socksSchema from "./db/socksSchema.js";
export {
  openSocksDb,
  openSocksDbReadonly,
  ensureSocksSchema,
  openAndMigrateSocks,
  type SocksDb,
  type SocksDrizzleDb,
} from "./db/socksClient.js";

// SOCKS-proxied per-app DB queries (writes + reads for the merge layer).
export {
  upsertSocksMinuteBuckets,
  rollupSocksMinuteToHour,
  socksRollupCutoff,
  SOCKS_MINUTE_KEEP_HOURS,
  pruneSocksRetention,
  setSocksLastPoll,
  getSocksCollectorStatus,
  recordSocksGapStart,
  closeSocksGap,
  getOpenSocksGap,
  getSocksPerApp,
  getSocksPerAppByCategory,
  getSocksTotals,
  getSocksTimeseries,
  type SocksTimeRange,
  type SocksAppTotals,
  type SocksAppCategoryTotals,
  type SocksWindowTotals,
  type SocksTimeseries,
  type SocksTimeseriesSeries,
  type SocksTimeseriesBucket,
  type SocksCollectorStatus,
} from "./db/socksQueries.js";
