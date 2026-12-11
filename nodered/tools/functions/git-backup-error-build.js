const detail = String(msg.payload ?? "erro desconhecido").replace(/[\r\n]+/g, " ").slice(0, 240);
node.error("git_backup_request_failed detail=" + detail, msg);
return msg;
