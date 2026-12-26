// Render only with the canonical channels and holds from the trusted main checkout.
import fs from "node:fs";
import { imageChannelsForMode, mirrorDemoImages, replaceServiceImage } from "../docker-auto-update.mjs";

const { scope, images, real, demo } = JSON.parse(fs.readFileSync(0, "utf8"));
const channels = ["home-assistant-core", "containers"].includes(scope) && imageChannelsForMode(scope);
if (!channels || !images.length || images.length > channels.length ||
    mirrorDemoImages(demo, real) !== demo) throw Error("invalid base or scope");

let updated = real;
const seen = new Set();
for (const { service, digest } of images) {
  const channel = channels.find(c => c.service === service);
  if (!channel || seen.has(service) || !/^[a-f0-9]{64}$/.test(digest)) throw Error("invalid image");
  seen.add(service);
  const prefix = channel.repo + "@sha256:";
  const { compose, current } = replaceServiceImage(updated, service, prefix + digest);
  if (!current.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(current.slice(prefix.length)) ||
      updated === compose) throw Error("invalid transition");
  updated = compose;
}
process.stdout.write(JSON.stringify([updated, mirrorDemoImages(demo, updated)]));
