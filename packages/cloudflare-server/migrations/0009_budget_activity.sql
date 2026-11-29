-- Shared activity eligibility for the monthly projection and drilldown.
CREATE VIEW budget_activity AS
SELECT t.id, t.date, t.amount, t.notes, t.is_child AS isSplit,
    t.payee_id, t.description, t.imported_description, t.account_id,
    a.name AS account,
    CASE WHEN m.record_key IS NULL THEN t.category_id ELSE json_extract(m.row_json, '$.transferId') END AS category
  FROM budget_transactions t
  JOIN budget_accounts a ON a.id = t.account_id AND a.offbudget = 0
  LEFT JOIN budget_transactions p ON t.is_child = 1 AND p.id = t.parent_id
  LEFT JOIN budget_records m ON m.table_name = 'category_mapping' AND m.record_key = t.category_id
  WHERE t.tombstone = 0 AND t.is_parent = 0 AND t.category_id IS NOT NULL
    AND (t.is_child = 0 OR p.tombstone = 0);
