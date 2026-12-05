const current = msg.vault.current;
current.failure_started_at = null;
current.recovery_started_at = null;
current.reason = "ok";
current.phase = "healthy";
return msg;
