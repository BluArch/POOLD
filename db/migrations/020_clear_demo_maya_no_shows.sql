-- One-time reset for the hosted demo account, through its last verified strike (UTC).
DELETE FROM no_shows
WHERE DATABASE() = 'poold'
  AND user_id = 'demo-maya'
  AND created_at <= '2026-11-16 05:53:47.357'
  AND EXISTS (
    SELECT 1 FROM users WHERE id = 'demo-maya' AND demo = TRUE
  );
