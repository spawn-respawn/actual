import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Block } from '@actual-app/components/block';
import { ButtonWithLoading } from '@actual-app/components/button';
import { Text } from '@actual-app/components/text';
import { theme } from '@actual-app/components/theme';
import { send } from '@actual-app/core/platform/client/connection';
import { format } from 'date-fns';

import { isAstroBudget } from '#astro-budget-mode';
import { useMetadataPref } from '#hooks/useMetadataPref';

import { Setting } from './UI';

async function exportActualZip(budgetName: string) {
  const worker = new Worker(
    new URL('../../astro/astro-export.worker.ts', import.meta.url),
    { type: 'module' },
  );
  try {
    return await new Promise<Uint8Array>((resolve, reject) => {
      worker.onerror = reject;
      worker.onmessageerror = reject;
      worker.onmessage = ({ data }: MessageEvent<Uint8Array | null>) => {
        if (data) resolve(data);
        else reject(new Error('Could not create Actual archive'));
      };
      worker.postMessage(budgetName);
    });
  } finally {
    worker.terminate();
  }
}

export function ExportBudget() {
  const { t } = useTranslation();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [budgetName] = useMetadataPref('budgetName');
  const [encryptKeyId] = useMetadataPref('encryptKeyId');

  async function onExport(portable = false) {
    setIsLoading(true);
    setError(null);
    setWarnings([]);

    try {
      const response = portable
        ? { data: await exportActualZip(budgetName ?? 'Actual'), warnings: [] }
        : await send('export-budget');
      if (!response.data) {
        setError('export-failed');
        return;
      }
      setWarnings(response.warnings ?? []);
      await window.Actual.saveFile(
        response.data,
        `${format(new Date(), 'yyyy-MM-dd')}-${budgetName}.${isAstroBudget && !portable ? 'json' : 'zip'}`,
        t('Export budget'),
      );
    } catch {
      setError('export-failed');
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <Setting
      primaryAction={
        <>
          {isAstroBudget && (
            <ButtonWithLoading
              onPress={() => onExport(true)}
              isLoading={isLoading}
            >
              <Trans>Export Actual ZIP</Trans>
            </ButtonWithLoading>
          )}
          <ButtonWithLoading onPress={() => onExport()} isLoading={isLoading}>
            <Trans>Export data</Trans>
          </ButtonWithLoading>
          {error && (
            <Block style={{ color: theme.errorText, marginTop: 15 }}>
              {t(
                'An unknown error occurred while exporting. Please report this as a new issue on GitHub.',
              )}
            </Block>
          )}
          {warnings.includes('exceeds-import-size-limit') && (
            <Block style={{ color: theme.warningText, marginTop: 15 }}>
              <Trans>
                This export is larger than Actual can safely re-import. You may
                not be able to restore this backup.
              </Trans>
            </Block>
          )}
          {warnings.includes('may-exceed-available-memory') && (
            <Block style={{ color: theme.warningText, marginTop: 15 }}>
              <Trans>
                This export is larger than the memory available on this device.
                Restoring it here may fail.
              </Trans>
            </Block>
          )}
        </>
      }
    >
      {isAstroBudget ? (
        <Text>
          <Trans>
            Choose Export Actual ZIP to import this budget into another Actual
            instance, or Export data for a JSON snapshot. Neither file is
            encrypted.
          </Trans>
        </Text>
      ) : (
        <Text>
          <Trans>
            <strong>Export</strong> your data as a zip file containing{' '}
            <code>db.sqlite</code> and <code>metadata.json</code> files. It can
            be imported into another Actual instance by closing an open file (if
            any), then clicking the "Import file" button, then choosing
            "Actual."
          </Trans>
        </Text>
      )}
      {encryptKeyId ? (
        <Text>
          <Trans>
            Even though encryption is enabled, the exported zip file will not
            have any encryption.
          </Trans>
        </Text>
      ) : null}
    </Setting>
  );
}
