if (msg._vault_test !== true) return null;
if (msg._vault_test_kind === "report") return [msg, null];
if (msg._vault_test_kind === "evaluate") return [null, msg];
return null;
