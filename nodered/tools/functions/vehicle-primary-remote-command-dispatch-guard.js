const TEST_MODE =
    msg._vehicle_primary_remote_command_test === true ||
    msg.payload?.test_mode === true;

if (!TEST_MODE) return [msg, msg.vehicle_command_notice?.confirmed === true ? null : msg, null];

msg.payload = {
    ...msg.payload,
    test_mode: true,
    simulated: true,
    dispatched: false,
    notification_sent: false,
    persistent_notification_created: false
};
return [null, null, msg];
