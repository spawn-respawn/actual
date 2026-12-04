-- Legacy Actual stores the payee reference in transactions.description.
-- Repair only missing links with a known, active mapped payee.
UPDATE budget_transactions AS t
SET payee_id = p.id
FROM budget_records AS mapping
JOIN budget_payees AS p ON p.id = json_extract(mapping.row_json, '$.targetId')
  AND p.tombstone = 0
WHERE mapping.table_name = 'payee_mapping'
  AND mapping.record_key = t.description
  AND t.payee_id IS NULL;

UPDATE budget_revisions SET revision = revision + 1
WHERE id = 'hosted-budget' AND changes() > 0;
