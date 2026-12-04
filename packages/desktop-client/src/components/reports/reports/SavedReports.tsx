import { Trans, useTranslation } from 'react-i18next';

import { View } from '@actual-app/components/view';

import { Link } from '#components/common/Link';
import { Page } from '#components/Page';
import { useReports } from '#hooks/useReports';

export function SavedReports() {
  const { t } = useTranslation();
  const { data: reports = [], isPending, isError } = useReports();

  return (
    <Page header={t('Saved reports')}>
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 8,
          marginBottom: 16,
        }}
      >
        <Link variant="button" to="/reports/net-worth">
          <Trans>Net Worth</Trans>
        </Link>
        <Link variant="button" to="/reports/cash-flow">
          <Trans>Cash Flow</Trans>
        </Link>
        <Link variant="button" to="/reports/custom">
          <Trans>New report</Trans>
        </Link>
      </View>
      {isPending ? (
        <p role="status">
          <Trans>Loading reports...</Trans>
        </p>
      ) : isError ? (
        <p role="alert">
          <Trans>Could not load saved reports.</Trans>
        </p>
      ) : reports.length === 0 ? (
        <p>
          <Trans>No saved reports yet.</Trans>
        </p>
      ) : (
        <ul>
          {reports.map(report => (
            <li key={report.id}>
              <Link
                variant="internal"
                to={`/reports/custom/${report.id}`}
                className="tw:inline-block tw:py-2 tw:underline"
              >
                {report.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
