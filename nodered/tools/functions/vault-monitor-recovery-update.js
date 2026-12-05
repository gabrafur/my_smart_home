const current = msg.vault.current;
current.failure_started_at = null;
current.reason = "ok";
if (!Number.isFinite(current.recovery_started_at)) current.recovery_started_at = msg.vault.now;
msg.vault.recovery_elapsed_s = (msg.vault.now - current.recovery_started_at) / 1000;
current.phase = "recovering";
return msg;
