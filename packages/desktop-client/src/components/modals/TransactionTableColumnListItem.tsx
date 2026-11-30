import React from 'react';
import { GridListItem } from 'react-aria-components';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { SvgMenu } from '@actual-app/components/icons/v1';
import { Text } from '@actual-app/components/text';
import { theme } from '@actual-app/components/theme';
import { Toggle } from '@actual-app/components/toggle';

import { isTransactionTableColumnLocked } from '#components/transactions/table/columns';
import type {
  TransactionTableColumn,
  TransactionTableColumnId,
} from '#components/transactions/table/columns';

type TransactionTableColumnListItemProps = {
  column: TransactionTableColumn;
  label: string;
  onToggle: (id: TransactionTableColumnId, isVisible: boolean) => void;
};

export function TransactionTableColumnListItem({
  column,
  label,
  onToggle,
}: TransactionTableColumnListItemProps) {
  const { t } = useTranslation();
  const isLocked = isTransactionTableColumnLocked(column.id);

  return (
    <GridListItem
      id={column.id}
      textValue={label}
      className="tw:mb-[4px] tw:flex tw:flex-row tw:items-center tw:gap-[10px] tw:rounded-[6px] tw:border tw:border-solid tw:border-table-border tw:bg-table-surface tw:px-[10px] tw:py-[8px] tw:outline-none tw:data-hovered:bg-table-row-hover tw:data-dragging:opacity-50 tw:data-focus-visible:[box-shadow:0_0_0_2px_var(--color-formInputBorderSelected)]"
    >
      <Button
        slot="drag"
        variant="bare"
        aria-label={t('Reorder {{ columnName }} column', {
          columnName: label,
        })}
        style={{
          cursor: 'grab',
          color: theme.pageTextSubdued,
          padding: 4,
        }}
      >
        <SvgMenu width={12} height={12} />
      </Button>
      <Text
        style={{
          flex: 1,
          color: column.hidden ? theme.pageTextSubdued : theme.tableText,
        }}
      >
        {label}
      </Text>
      {isLocked ? (
        <Text
          style={{
            color: theme.pageTextSubdued,
            fontStyle: 'italic',
            fontSize: 12,
          }}
        >
          <Trans>Always shown</Trans>
        </Text>
      ) : (
        <Toggle
          id={`toggle-column-${column.id}`}
          aria-label={label}
          isOn={!column.hidden}
          onToggle={isVisible => onToggle(column.id, isVisible)}
        />
      )}
    </GridListItem>
  );
}
