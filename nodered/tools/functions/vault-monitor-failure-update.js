const current = msg.vault.current;
current.recovery_started_at = null;
current.reason = msg.vault.reason;
if (current.incident_open !== true) current.phase = "checking";
if (!Number.isFinite(current.failure_started_at)) current.failure_started_at = msg.vault.now;
msg.vault.failure_elapsed_s = (msg.vault.now - current.failure_started_at) / 1000;
return msg;
