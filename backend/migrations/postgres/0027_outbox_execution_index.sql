-- Index for the intent roll-up path: rules/outbox.rs roll_up_execution_status
-- resolves an execution's outcome via three correlated subqueries of the form
-- `automation_outbox o WHERE o.execution_id = rule_executions.id`. Without an
-- index on `execution_id`, each settlement scans the outbox (which grows one
-- row per matched rule execution and is never pruned), so intent completion
-- latency grows linearly with the table. The claim/lease indexes from 0009
-- only cover the worker claim predicates, not this join column.
CREATE INDEX idx_automation_outbox_execution ON automation_outbox (execution_id);
