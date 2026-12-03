// Read-only adapter: the host bridge owns request/processing markers and result lines.
const DIR = "/run/daily-update-trigger";
// Heavy I/O stages only; light daytime stages do not open a maintenance context.
const STAGES = ["offsite-backup", "dietpi", "home-assistant-core", "containers", "codex-cli", "repository-dependency"];
const present = (name) => {
    try { return fs.lstatSync(DIR + "/" + name).isFile(); }
    catch (error) { if (error.code === "ENOENT") return false; throw error; }
};
const firstLine = (name) => {
    let fd;
    try { fd = fs.openSync(DIR + "/" + name, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
    catch (error) { if (error.code === "ENOENT") return ""; throw error; }
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.size > 8192) throw Error("maintenance_fact_identity");
        return fs.readFileSync(fd, "utf8").split("\n")[0];
    } finally { fs.closeSync(fd); }
};
const instant = (line, field) => {
    const value = line.match(new RegExp("\\b" + field + "=(\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(?:\\.\\d+)?Z)(?:\\s|$)"))?.[1];
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
};
try {
    const stages = STAGES.map((stage) => {
        const line = firstLine(stage + "-result");
        const status = line.match(/\bstatus=([a-z_]+)\b/)?.[1] ?? null;
        const running = status === "running" || present(stage + "-processing");
        return {
            stage,
            state: running ? "running" : present(stage + "-requested") ? "requested" : "idle",
            started_at: instant(line, "started_at"),
            finished_at: running ? null : instant(line, "finished_at")
        };
    });
    msg.maintenance_facts = { version: 1, readable: true, observed_at: Date.now(), stages };
} catch (error) {
    // Unknown facts never prove maintenance: the gate falls back to immediate pushes.
    msg.maintenance_facts = { version: 1, readable: false, observed_at: Date.now(),
        reason: String(error.code ?? error.message ?? "unknown").replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 60), stages: [] };
    node.status({ fill: "yellow", shape: "ring", text: "etapas ilegíveis: " + msg.maintenance_facts.reason });
}
return msg;
