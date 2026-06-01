import { Autocomplete, Box, Chip, Container, FormControl, Stack, TextField, Typography } from "@mui/material";
import { enqueueSnackbar } from "notistack";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { NoMarginHelperText, SettingSection, SettingSectionContent } from "../../component/Admin/Settings/Settings.tsx";
import { SavingFloat } from "../../component/Admin/Settings/SettingWrapper.tsx";
import FacebookCircularProgress from "../../component/Common/CircularProgress.tsx";
import { DenseFilledTextField } from "../../component/Common/StyledComponents.tsx";
import SettingForm from "../../component/Pages/Setting/SettingForm.tsx";
import PageContainer from "../../component/Pages/PageContainer.tsx";
import PageHeader from "../../component/Pages/PageHeader.tsx";
import localApi from "../api/client.ts";
import { Settings as SettingsModel } from "../api/types.ts";
import HealthIndicator from "../components/HealthIndicator.tsx";
import RefreshButton from "../components/RefreshButton.tsx";
import { ErrorState } from "../components/StateViews.tsx";
import { useApiResource } from "../hooks/useApiResource.ts";

const numberOrEmpty = (v: number | undefined): string => (v === undefined || Number.isNaN(v) ? "" : String(v));

const SettingsPage = () => {
  const { t } = useTranslation("dashboard");
  const formRef = useRef<HTMLFormElement>(null);

  const settingsResource = useApiResource((signal) => localApi.getSettings(signal), []);
  const health = useApiResource((signal) => localApi.getHealth(signal), []);

  // Local editable copy; `original` is the last loaded/saved baseline.
  const [draft, setDraft] = useState<SettingsModel | undefined>(undefined);
  const [original, setOriginal] = useState<SettingsModel | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);

  // Hydrate the editable copy whenever fresh settings arrive.
  useEffect(() => {
    if (settingsResource.data) {
      setDraft(settingsResource.data);
      setOriginal(settingsResource.data);
    }
  }, [settingsResource.data]);

  const dirty = useMemo(
    () => !!draft && !!original && JSON.stringify(draft) !== JSON.stringify(original),
    [draft, original],
  );

  const patch = useCallback((p: Partial<SettingsModel>) => {
    setDraft((prev) => (prev ? { ...prev, ...p } : prev));
  }, []);

  const revert = useCallback(() => {
    if (original) setDraft(original);
  }, [original]);

  const submit = useCallback(() => {
    if (!draft) return;
    if (formRef.current && !formRef.current.checkValidity()) {
      formRef.current.reportValidity();
      return;
    }
    setSubmitting(true);
    localApi
      .putSettings(draft)
      .then(() => {
        setOriginal(draft);
        enqueueSnackbar({ message: t("local.settings.saved"), variant: "success" });
        // Health (e.g. excluded processes / endpoint reachability) may change.
        health.refresh();
      })
      .catch((e: { message?: string }) => {
        enqueueSnackbar({
          message: t("local.settings.saveFailed", { message: e.message ?? "" }),
          variant: "error",
        });
      })
      .finally(() => setSubmitting(false));
  }, [draft, t, health]);

  return (
    <PageContainer>
      <Container maxWidth="lg">
        <PageHeader
          title={t("local.nav.settings")}
          loading={settingsResource.refreshing || health.refreshing}
          secondaryAction={
            <RefreshButton
              onClick={() => {
                settingsResource.refresh();
                health.refresh();
              }}
              loading={settingsResource.refreshing}
            />
          }
        />

        {settingsResource.error && !draft ? (
          <ErrorState message={settingsResource.error.message} onRetry={settingsResource.refresh} />
        ) : settingsResource.loading && !draft ? (
          <Box sx={{ display: "flex", justifyContent: "center", py: 12 }}>
            <FacebookCircularProgress />
          </Box>
        ) : draft ? (
          <Box>
            <Box component="form" ref={formRef} onSubmit={(e) => e.preventDefault()}>
              <Stack spacing={5}>
                <SettingSection>
                  <Typography variant="h6" gutterBottom>
                    {t("local.settings.collector")}
                  </Typography>
                  <SettingSectionContent>
                    <SettingForm title={t("local.settings.clashEndpoint")} lgWidth={6}>
                      <FormControl fullWidth>
                        <DenseFilledTextField
                          required
                          placeholder="http://127.0.0.1:9090"
                          value={draft.clashEndpoint}
                          onChange={(e) => patch({ clashEndpoint: e.target.value })}
                        />
                        <NoMarginHelperText>{t("local.settings.clashEndpointDes")}</NoMarginHelperText>
                      </FormControl>
                    </SettingForm>

                    <SettingForm title={t("local.settings.pollInterval")} lgWidth={6}>
                      <FormControl fullWidth>
                        <DenseFilledTextField
                          required
                          slotProps={{ input: { type: "number", inputProps: { min: 200, step: 100 } } }}
                          value={numberOrEmpty(draft.pollIntervalMs)}
                          onChange={(e) => patch({ pollIntervalMs: Number(e.target.value) })}
                        />
                        <NoMarginHelperText>{t("local.settings.pollIntervalDes")}</NoMarginHelperText>
                      </FormControl>
                    </SettingForm>
                  </SettingSectionContent>
                </SettingSection>

                <SettingSection>
                  <Typography variant="h6" gutterBottom>
                    {t("local.settings.retention")}
                  </Typography>
                  <SettingSectionContent>
                    <SettingForm title={t("local.settings.retentionMinute")} lgWidth={6}>
                      <FormControl fullWidth>
                        <DenseFilledTextField
                          required
                          slotProps={{ input: { type: "number", inputProps: { min: 1, step: 1 } } }}
                          value={numberOrEmpty(draft.retentionMinuteDays)}
                          onChange={(e) => patch({ retentionMinuteDays: Number(e.target.value) })}
                        />
                        <NoMarginHelperText>{t("local.settings.retentionMinuteDes")}</NoMarginHelperText>
                      </FormControl>
                    </SettingForm>

                    <SettingForm title={t("local.settings.retentionHour")} lgWidth={6}>
                      <FormControl fullWidth>
                        <DenseFilledTextField
                          required
                          slotProps={{ input: { type: "number", inputProps: { min: 1, step: 1 } } }}
                          value={numberOrEmpty(draft.retentionHourDays)}
                          onChange={(e) => patch({ retentionHourDays: Number(e.target.value) })}
                        />
                        <NoMarginHelperText>{t("local.settings.retentionHourDes")}</NoMarginHelperText>
                      </FormControl>
                    </SettingForm>
                  </SettingSectionContent>
                </SettingSection>

                <SettingSection>
                  <Typography variant="h6" gutterBottom>
                    {t("local.settings.filtering")}
                  </Typography>
                  <SettingSectionContent>
                    <SettingForm title={t("local.settings.excludeProcesses")} lgWidth={8}>
                      <FormControl fullWidth>
                        <Autocomplete
                          multiple
                          freeSolo
                          options={[]}
                          value={draft.excludeProcesses}
                          onChange={(_e, value) =>
                            patch({ excludeProcesses: (value as string[]).map((v) => v.trim()).filter(Boolean) })
                          }
                          renderTags={(value, getTagProps) =>
                            value.map((option, index) => {
                              const { key, ...chipProps } = getTagProps({ index });
                              return <Chip key={key} size="small" label={option} {...chipProps} />;
                            })
                          }
                          renderInput={(params) => (
                            <TextField
                              {...params}
                              variant="filled"
                              placeholder={t("local.settings.excludeProcessesPlaceholder")}
                            />
                          )}
                        />
                        <NoMarginHelperText>{t("local.settings.excludeProcessesDes")}</NoMarginHelperText>
                      </FormControl>
                    </SettingForm>
                  </SettingSectionContent>
                </SettingSection>

                <SettingSection>
                  <Typography variant="h6" gutterBottom>
                    {t("local.settings.status")}
                  </Typography>
                  <SettingSectionContent>
                    <HealthIndicator health={health.data} loading={health.loading} bare />
                  </SettingSectionContent>
                </SettingSection>
              </Stack>

              <SavingFloat in={dirty} submitting={submitting} revert={revert} submit={submit} />
            </Box>
          </Box>
        ) : null}
      </Container>
    </PageContainer>
  );
};

export default SettingsPage;
