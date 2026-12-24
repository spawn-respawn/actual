import {
  FunctionArgumentType,
  FunctionPlugin,
  HyperFormula,
  SimpleRangeValue,
} from 'hyperformula';
import enUS from 'hyperformula/i18n/languages/enUS';

export type FormulaValue = string | number | boolean | null;

class BudgetFormulaPlugin extends FunctionPlugin {
  integerToAmount(ast: unknown, state: unknown) {
    return this.runFunction(
      (ast as { args: never[] }).args,
      state as never,
      this.metadata('INTEGER_TO_AMOUNT'),
      (amount: number, decimals = 2) => amount / 10 ** decimals,
    );
  }

  formatNumber(ast: unknown, state: unknown) {
    return this.runFunction(
      (ast as { args: never[] }).args,
      state as never,
      this.metadata('FORMATNUMBER'),
      (value: number, decimals = 2, thousands = ',', decimal = '.') => {
        const number = Number(value);
        if (Number.isNaN(number)) return '';
        const fixed = number.toFixed(Number(decimals));
        const [integer, fraction] = fixed.split('.');
        const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, thousands);
        return Number(decimals) > 0 && fraction
          ? `${grouped}${decimal}${fraction}`
          : grouped;
      },
    );
  }

  formatCurrency(ast: unknown, state: unknown) {
    return this.runFunction(
      (ast as { args: never[] }).args,
      state as never,
      this.metadata('FORMATCURRENCY'),
      (
        value: number,
        symbol = '$',
        decimals = 2,
        thousands = ',',
        decimal = '.',
        position = 'before',
        space = false,
      ) => {
        const number = Number(value);
        if (Number.isNaN(number)) return '';
        const fixed = Math.abs(number).toFixed(Number(decimals));
        const [integer, fraction] = fixed.split('.');
        const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, thousands);
        const formatted =
          Number(decimals) > 0 && fraction
            ? `${grouped}${decimal}${fraction}`
            : grouped;
        const separator = space ? ' ' : '';
        const text =
          position === 'after'
            ? `${formatted}${separator}${symbol}`
            : `${symbol}${separator}${formatted}`;
        return number < 0 ? `-${text}` : text;
      },
    );
  }

  balanceOf(ast: unknown, state: unknown) {
    return this.runFunction(
      (ast as { args: never[] }).args,
      state as never,
      this.metadata('BALANCE_OF'),
      (_account: string) => 0,
    );
  }

  query(ast: unknown, state: unknown) {
    return this.runFunction(
      (ast as { args: never[] }).args,
      state as never,
      this.metadata('QUERY'),
      (_query: string) => 0,
    );
  }

  queryCount(ast: unknown, state: unknown) {
    return this.runFunction(
      (ast as { args: never[] }).args,
      state as never,
      this.metadata('QUERY_COUNT'),
      (_query: string) => 0,
    );
  }

  queryExtractCategories(ast: unknown, state: unknown) {
    return this.runFunction(
      (ast as { args: never[] }).args,
      state as never,
      this.metadata('QUERY_EXTRACT_CATEGORIES'),
      () => SimpleRangeValue.onlyValues([['']]),
    );
  }
}

BudgetFormulaPlugin.implementedFunctions = {
  INTEGER_TO_AMOUNT: {
    method: 'integerToAmount',
    parameters: [
      { argumentType: FunctionArgumentType.NUMBER },
      {
        argumentType: FunctionArgumentType.NUMBER,
        optionalArg: true,
        defaultValue: 2,
      },
    ],
  },
  FORMATNUMBER: {
    method: 'formatNumber',
    parameters: [
      { argumentType: FunctionArgumentType.NUMBER },
      {
        argumentType: FunctionArgumentType.NUMBER,
        optionalArg: true,
        defaultValue: 2,
      },
      {
        argumentType: FunctionArgumentType.STRING,
        optionalArg: true,
        defaultValue: ',',
      },
      {
        argumentType: FunctionArgumentType.STRING,
        optionalArg: true,
        defaultValue: '.',
      },
    ],
  },
  FORMATCURRENCY: {
    method: 'formatCurrency',
    parameters: [
      { argumentType: FunctionArgumentType.NUMBER },
      {
        argumentType: FunctionArgumentType.STRING,
        optionalArg: true,
        defaultValue: '$',
      },
      {
        argumentType: FunctionArgumentType.NUMBER,
        optionalArg: true,
        defaultValue: 2,
      },
      {
        argumentType: FunctionArgumentType.STRING,
        optionalArg: true,
        defaultValue: ',',
      },
      {
        argumentType: FunctionArgumentType.STRING,
        optionalArg: true,
        defaultValue: '.',
      },
      {
        argumentType: FunctionArgumentType.STRING,
        optionalArg: true,
        defaultValue: 'before',
      },
      {
        argumentType: FunctionArgumentType.BOOLEAN,
        optionalArg: true,
        defaultValue: false,
      },
    ],
  },
  BALANCE_OF: {
    method: 'balanceOf',
    parameters: [{ argumentType: FunctionArgumentType.STRING }],
  },
  QUERY: {
    method: 'query',
    parameters: [{ argumentType: FunctionArgumentType.STRING }],
  },
  QUERY_COUNT: {
    method: 'queryCount',
    parameters: [{ argumentType: FunctionArgumentType.STRING }],
  },
  QUERY_EXTRACT_CATEGORIES: {
    method: 'queryExtractCategories',
    parameters: [{ argumentType: FunctionArgumentType.STRING }],
  },
};

const translations = {
  enUS: {
    INTEGER_TO_AMOUNT: 'INTEGER_TO_AMOUNT',
    FORMATNUMBER: 'FORMATNUMBER',
    FORMATCURRENCY: 'FORMATCURRENCY',
    BALANCE_OF: 'BALANCE_OF',
    QUERY: 'QUERY',
    QUERY_COUNT: 'QUERY_COUNT',
    QUERY_EXTRACT_CATEGORIES: 'QUERY_EXTRACT_CATEGORIES',
  },
};

let formulaSupportReady = false;

function ensureFormulaSupport() {
  if (formulaSupportReady) return;
  if (!HyperFormula.getRegisteredLanguagesCodes().includes('enUS')) {
    HyperFormula.registerLanguage('enUS', enUS);
  }
  HyperFormula.registerFunctionPlugin(BudgetFormulaPlugin, translations);
  formulaSupportReady = true;
}

function currentDay() {
  return new Date().toISOString().slice(0, 10);
}

export function evaluateFormula(
  formula: string,
  transaction: Record<string, unknown>,
): FormulaValue {
  if (!formula || !formula.startsWith('=')) {
    throw new Error('Formula must start with =');
  }
  ensureFormulaSupport();
  const hfInstance = HyperFormula.buildEmpty({
    licenseKey: 'gpl-v3',
    language: 'enUS',
    dateFormats: ['DD/MM/YYYY', 'YYYY-MM-DD', 'YYYY/MM/DD'],
  });
  try {
    const sheetName = hfInstance.addSheet('Sheet1');
    const sheetId = hfInstance.getSheetId(sheetName);
    if (sheetId === undefined) throw new Error('Failed to create sheet');
    const fields: Record<string, unknown> = {
      ...transaction,
      today: currentDay(),
      account_name: transaction._account_name ?? '',
      category_name: transaction._category_name ?? '',
    };
    for (const [key, value] of Object.entries(fields)) {
      if (key.startsWith('_')) continue;
      const cellValue =
        value === undefined || value === null || typeof value === 'object'
          ? ''
          : (value as string | number | boolean);
      hfInstance.addNamedExpression(key, cellValue);
    }
    hfInstance.setCellContents({ sheet: sheetId, col: 0, row: 0 }, [[formula]]);
    const cellValue = hfInstance.getCellValue({
      sheet: sheetId,
      col: 0,
      row: 0,
    });
    if (cellValue && typeof cellValue === 'object' && 'type' in cellValue) {
      throw new Error(
        `Formula error: ${String((cellValue as { message?: unknown }).message ?? 'unknown')}`,
      );
    }
    if (typeof cellValue === 'number') {
      return Math.round((Math.round(cellValue * 100) / 100) * 100);
    }
    if (typeof cellValue === 'string' || typeof cellValue === 'boolean') {
      return cellValue;
    }
    return null;
  } finally {
    hfInstance.destroy();
  }
}

export type SetRuleAction = {
  field: string;
  value?: unknown;
  options?: {
    formula?: string;
    template?: string;
    splitIndex?: number;
  };
};

function amountToInteger(value: number) {
  return Math.round(value * 100);
}

function formulaValueForField(
  field: string,
  result: FormulaValue,
): unknown | undefined {
  if (field === 'amount') {
    const number =
      typeof result === 'number' ? result : parseFloat(String(result));
    return Number.isFinite(number) ? amountToInteger(number) : undefined;
  }
  if (field === 'date') {
    return typeof result === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(result)
      ? result
      : undefined;
  }
  if (field === 'cleared' || field === 'reconciled') {
    if (typeof result === 'boolean') return result;
    return String(result).toLowerCase() === 'true';
  }
  return result === null ? '' : String(result);
}

export function executeSetRuleAction(
  action: SetRuleAction,
  transaction: Record<string, unknown>,
): string[] {
  if (!action.options?.formula) {
    return [];
  }
  try {
    const result = evaluateFormula(action.options.formula, transaction);
    const value = formulaValueForField(action.field, result);
    if (value === undefined) {
      return [`Formula for "${action.field}" produced an invalid value`];
    }
    transaction[action.field] = value;
    if (action.field === 'payee_name') {
      transaction.payee = 'new';
    }
    return [];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}

export function evaluateSplitFormula(
  formula: string,
  context: Record<string, unknown>,
): number | null {
  if (!formula.startsWith('=') || formula.length > 10_000) return null;
  try {
    const result = evaluateFormula(formula, context);
    const value =
      typeof result === 'number' ? result : parseFloat(String(result));
    return Number.isSafeInteger(value) && Math.abs(value) <= 999_999_999_999
      ? value
      : null;
  } catch {
    return null;
  }
}
