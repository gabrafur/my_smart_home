// One deadline per accepted command, at the end of the confirmation window of the visual policy. It only closes
// the per-target result; it never repeats the command.
const testMode = msg._external_command?.test_mode === true;
const id = msg.external_operation_id;
const end = Number(msg.external_expires_at);
if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id) || !Number.isFinite(end)) return null;
return { _external_lighting_test: testMode, external_close_reason: 'deadline', external_operation_id: id,
    delay: Math.max(0, end - Date.now()) };
