// Run only inside the independently enrolled broker. The authenticated
// channel owns the RPC session and signing key in each separate account.
import {designate, startReviewer, scopeHash, issueUnderLock} from "./delegated-review.mjs";

export async function supervise(broker) {
  const channels = [];
  try {
    if (await broker.admissionReady() !== true || typeof broker.withAdmissionLock !== "function") throw Error("issuer_not_ready");
    const snapshot = () => broker.snapshot();
    const review = await designate({
      snapshot, grants:() => broker.grants(), directory:broker.journal,
      async connect(reviewer, files, author) {
        const channel = await broker.open(reviewer, files);
        channels.push(channel);
        const session = await startReviewer(channel.rpc, channel.cwd, author);
        return {...session, authenticatedKey:channel.fingerprint,
          mountedHashes:() => channel.mountedHashes(),
          assess:request => session.assess(request, body => channel.sign(body))};
      }
    });
    // Only reserve the operation after both reviewer sessions exist.
    const operation = await broker.prepare(scopeHash(snapshot()));
    return await review(() => broker.readPlan(operation), evidence => {
      if (operation !== evidence.plan.operation) throw Error("operation_changed");
      return issueUnderLock(broker, evidence);
    });
  } finally {
    await Promise.allSettled(channels.map(async channel => channel.close()));
  }
}
