CREATE INDEX project_payments_by_user ON project_events (project_id, environment, user_id, occurred_at)
  WHERE event_type IN ('payment.completed', 'payment.refunded');
