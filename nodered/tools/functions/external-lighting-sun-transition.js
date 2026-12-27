// Both sun nodes also report the current position when Home Assistant reconnects. Act only when it differs from the
// last position seen since Node-RED started; after a Node-RED restart the memory is empty and the recovery asks instead.
const event = msg.sun_event;
delete msg.sun_event;
const known = (value) => value === "above_horizon" || value === "below_horizon";
const now = event?.new_state?.state;
if (!known(now)) return null;
const previous = event.old_state?.state;
const last = flow.get("external_lighting_sun_position", "memoryOnly")
  ?? (known(previous) ? previous : undefined);
flow.set("external_lighting_sun_position", now, "memoryOnly");
if (last === undefined || last === now) return null;
return now === "below_horizon" ? [msg, null] : [null, msg];
