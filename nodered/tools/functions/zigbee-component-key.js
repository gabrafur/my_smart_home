function componentKey(component) {
    let hash = 0x811c9dc5;
    for (const byte of Buffer.from(component, "utf8")) {
        hash ^= byte;
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    const slug = component.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
        .replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    return `${slug || "component"}_${hash.toString(16).padStart(8, "0")}`;
}
