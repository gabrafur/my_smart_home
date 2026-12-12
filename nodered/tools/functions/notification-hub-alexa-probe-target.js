const service = global.get("publicBindings")?.roles?.mobile_primary?.services?.notify?.target_service;
const name = typeof service === "string" ? /^notify\.([a-z0-9_]+)$/.exec(service)?.[1] : null;
const device = name?.match(/^alexa_media_(?!last_called(?:_|$))([a-z0-9_]+)$/)?.[1];
msg._alexa_probe = { service: name ?? null, entity: device ? `media_player.${device}` : null };
return msg;
