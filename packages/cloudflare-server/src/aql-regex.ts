type AqlObject = { [key: string]: AqlValue };
type AqlValue = string | number | boolean | null | AqlObject | AqlValue[];
type QueryRecord = AqlObject;
const clientFilterOperators = new Set(['$regexp', '$like', '$notlike']);

function parseAqlValue(value: unknown): AqlValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(parseAqlValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, parseAqlValue(item)]),
    );
  }
  throw new Error('Invalid AQL expression value');
}

export function hasRegexFilter(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasRegexFilter);
  if (!value || typeof value !== 'object') return false;
  const record = value as QueryRecord;
  return (
    Object.keys(record).some(key => clientFilterOperators.has(key)) ||
    Object.values(record).some(hasRegexFilter)
  );
}

export function broadenRegexFilters(input: unknown): AqlValue {
  const value = parseAqlValue(input);
  if (Array.isArray(value)) return value.map(broadenRegexFilters);
  if (!value || typeof value !== 'object') return value;
  const entries = Object.entries(value);
  const rest: AqlObject = {};
  const clauses: AqlValue[] = [];
  for (const [key, child] of entries) {
    if (
      !key.startsWith('$') &&
      child &&
      typeof child === 'object' &&
      !Array.isArray(child) &&
      Object.keys(child).some(operator => clientFilterOperators.has(operator))
    ) {
      clauses.push({ id: { $ne: null } });
      const operators = Object.fromEntries(
        Object.entries(child).filter(
          ([operator]) => !clientFilterOperators.has(operator),
        ),
      );
      if (Object.keys(operators).some(operator => operator !== '$transform')) {
        clauses.push({ [key]: operators });
      }
    } else {
      rest[key] = broadenRegexFilters(child);
    }
  }
  if (Object.keys(rest).length > 0) clauses.push(rest);
  if (clauses.length === 0) return rest;
  return clauses.length === 1 ? clauses[0] : { $and: clauses };
}

export function quoteAqlExpressionStrings(
  input: unknown[],
  replacements: Map<string, string>,
): AqlValue[] {
  const value = parseAqlValue(input);
  if (!Array.isArray(value)) throw new Error('Expected AQL expression list');
  let next = replacements.size;
  function visit(node: AqlValue): AqlValue {
    if (Array.isArray(node)) return node.map(visit);
    if (node && typeof node === 'object') {
      return Object.fromEntries(
        Object.entries(node).map(([key, child]) => [key, visit(child)]),
      );
    }
    if (
      typeof node === 'string' &&
      node.includes("'") &&
      !node.startsWith('$') &&
      !node.startsWith(':')
    ) {
      let marker = `__ACTUAL_AQL_LITERAL_${next++}__`;
      while ([...replacements.keys()].includes(marker)) {
        marker = `__ACTUAL_AQL_LITERAL_${next++}__`;
      }
      replacements.set(marker, node);
      return marker;
    }
    return node;
  }
  return value.map(visit);
}

export function bindAqlFilterValues(
  input: unknown,
  existingParams: Record<string, unknown>,
): { value: AqlValue; params: AqlObject } {
  const used = new Set(Object.keys(existingParams));
  const params: AqlObject = {};
  let index = 0;
  function bind(value: AqlValue): AqlValue {
    if (
      typeof value !== 'string' ||
      !value.includes("'") ||
      value.startsWith('$') ||
      value.startsWith(':')
    ) {
      return value;
    }
    let name = `__actual_aql_${index++}`;
    while (used.has(name)) name = `__actual_aql_${index++}`;
    used.add(name);
    params[name] = value;
    return `:${name}`;
  }
  function visit(value: AqlValue): AqlValue {
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== 'object') return value;
    const result: AqlObject = {};
    for (const [key, child] of Object.entries(value)) {
      if (key === '$transform') {
        result[key] = child;
      } else if (key === '$and' || key === '$or') {
        result[key] = visit(child);
      } else if (key.startsWith('$')) {
        result[key] = typeof child === 'string' ? bind(child) : visit(child);
      } else {
        result[key] = typeof child === 'string' ? bind(child) : visit(child);
      }
    }
    return result;
  }
  return { value: visit(parseAqlValue(input)), params };
}

export function expandOneofFilters(input: unknown): AqlValue {
  const value = parseAqlValue(input);
  if (Array.isArray(value)) return value.map(expandOneofFilters);
  if (!value || typeof value !== 'object') return value;
  const rest: AqlObject = {};
  const clauses: AqlValue[] = [];
  for (const [key, child] of Object.entries(value)) {
    if (
      !key.startsWith('$') &&
      child &&
      typeof child === 'object' &&
      !Array.isArray(child) &&
      '$oneof' in child
    ) {
      const { $oneof: choices, ...otherOperators } = child;
      if (!Array.isArray(choices)) {
        rest[key] = child;
      } else if (choices.length === 0) {
        clauses.push({ id: null });
      } else {
        clauses.push({
          $or: choices.map(choice => ({
            [key]: { ...otherOperators, $eq: choice },
          })),
        });
      }
    } else {
      rest[key] = expandOneofFilters(child);
    }
  }
  if (Object.keys(rest).length > 0) clauses.push(rest);
  if (clauses.length === 0) return rest;
  return clauses.length === 1 ? clauses[0] : { $and: clauses };
}

export function regexFilterFields(
  value: unknown,
  result = new Set<string>(),
): Set<string> {
  if (Array.isArray(value)) {
    value.forEach(item => regexFilterFields(item, result));
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as QueryRecord)) {
      if (!key.startsWith('$')) result.add(key);
      regexFilterFields(child, result);
    }
  }
  return result;
}

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(
      /[łøßœ]/g,
      char => ({ ł: 'l', ø: 'o', ß: 'ss', œ: 'oe' })[char] ?? char,
    )
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '');
}

function fieldValue(row: QueryRecord, path: string): AqlValue | undefined {
  if (path in row) return row[path];
  return path.split('.').reduce<AqlValue | undefined>((value, part) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value[part];
    }
    return undefined;
  }, row);
}

function transformValue(
  value: AqlValue | undefined,
  transform: AqlValue | undefined,
): AqlValue | undefined {
  const operator =
    typeof transform === 'string'
      ? transform
      : transform && typeof transform === 'object'
        ? Object.keys(transform as QueryRecord)[0]
        : null;
  if (operator === '$lower') {
    return typeof value === 'string' ? value.toLowerCase() : value;
  }
  if (operator === '$neg') return typeof value === 'number' ? -value : value;
  if (operator === '$day') return value;
  if (operator === '$month' && typeof value === 'string') {
    return value.slice(0, 7);
  }
  if (operator === '$year' && typeof value === 'string') {
    return value.slice(0, 4);
  }
  return value;
}

function like(pattern: string, value: string): boolean {
  const escaped = normalize(pattern)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replaceAll('%', '.*')
    .replaceAll('_', '.');
  return new RegExp(`^${escaped}$`, 'u').test(normalize(value));
}

function compare(
  left: AqlValue | undefined,
  right: AqlValue | undefined,
): number | null {
  if (typeof left === 'number' && typeof right === 'number') {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  if (typeof left === 'string' && typeof right === 'string') {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  return null;
}

function matchesOperator(
  actual: AqlValue | undefined,
  op: string,
  expected: AqlValue,
  transform: AqlValue | undefined,
): boolean {
  const transformed = transformValue(actual, transform);
  if (op === '$eq') return transformed === expected;
  if (op === '$ne') return transformed == null || transformed !== expected;
  if (op === '$oneof') {
    return (
      Array.isArray(expected) &&
      transformed !== undefined &&
      expected.includes(transformed)
    );
  }
  if (op === '$like') {
    return (
      typeof transformed === 'string' &&
      typeof expected === 'string' &&
      like(expected, transformed)
    );
  }
  if (op === '$notlike') {
    return (
      transformed == null ||
      (typeof transformed === 'string' &&
        typeof expected === 'string' &&
        !like(expected, transformed))
    );
  }
  if (op === '$regexp') {
    if (typeof expected !== 'string' || typeof transformed !== 'string') {
      return false;
    }
    if (expected.length > 256) {
      throw new Error('AQL regular expressions are limited to 256 characters');
    }
    if (/\([^)]*(?:[+*]|\|)[^)]*\)[+*{]/.test(expected)) {
      throw new Error(
        'Nested repetition is not allowed in AQL regular expressions',
      );
    }
    try {
      return new RegExp(expected).test(transformed);
    } catch {
      throw new Error('Invalid AQL regular expression');
    }
  }
  const order = compare(transformed, expected);
  if (order == null) return false;
  if (op === '$gt') return order > 0;
  if (op === '$gte') return order >= 0;
  if (op === '$lt') return order < 0;
  if (op === '$lte') return order <= 0;
  return false;
}

function matchesField(
  row: QueryRecord,
  field: string,
  condition: unknown,
): boolean {
  const parsed = parseAqlValue(condition);
  if (Array.isArray(parsed)) {
    return parsed.every(item => matchesField(row, field, item));
  }
  const actual = fieldValue(row, field);
  if (!parsed || typeof parsed !== 'object') return actual === parsed;
  const filters = parsed;
  const transform = filters.$transform;
  return Object.entries(filters).every(([op, expected]) => {
    if (op === '$transform') return true;
    return matchesOperator(actual, op, expected, transform);
  });
}

function matchesExpression(row: QueryRecord, expression: unknown): boolean {
  if (
    !expression ||
    typeof expression !== 'object' ||
    Array.isArray(expression)
  ) {
    return false;
  }
  return Object.entries(expression as QueryRecord).every(
    ([field, condition]) => {
      if (field === '$and') {
        return (
          !condition ||
          (Array.isArray(condition) &&
            condition.every(item => matchesExpression(row, item)))
        );
      }
      if (field === '$or') {
        return (
          !condition ||
          (Array.isArray(condition) &&
            (condition.length === 0 ||
              condition.some(item => matchesExpression(row, item))))
        );
      }
      return matchesField(row, field, condition);
    },
  );
}

export function matchesAqlFilters(
  row: Record<string, unknown>,
  filters: unknown[],
): boolean {
  const parsed = parseAqlValue(row);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return false;
  }
  return filters.every(filter => matchesExpression(parsed, filter));
}
