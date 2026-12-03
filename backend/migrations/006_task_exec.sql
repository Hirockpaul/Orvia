-- Link an approval card to the task step that is waiting for it, so approving continues the task.
ALTER TABLE command_approvals
  ADD COLUMN task_id  uuid REFERENCES tasks(id) ON DELETE CASCADE,
  ADD COLUMN step_idx int;
CREATE INDEX idx_cmd_approvals_task ON command_approvals(task_id) WHERE task_id IS NOT NULL;
