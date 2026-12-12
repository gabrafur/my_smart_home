if (msg.test_mode !== true) return null;

const key = "vehicle_lock_reminder_test_reading";
const reading = flow.get(key, "memoryOnly") ?? { lock: "locked", engine: "off" };
if (msg.reminder_test_lock) reading.lock = msg.reminder_test_lock;
if (msg.reminder_test_engine) reading.engine = msg.reminder_test_engine;
flow.set(key, reading, "memoryOnly");
msg.reminder_reading = { ...reading };
return msg;
