// This function body is embedded verbatim as the canonical Node-RED function.
function evaluateRepack(msg, flow, node) {
  const TEST = msg.test_mode === true;
  const retention = msg.recorderRetention ?? {};
  const targets = Array.isArray(retention.targetKeys) ? retention.targetKeys : [];
  if (!targets.length) return [null, null, null];
  const pending = msg.data?.attributes?.pending_targets;
  const state = String(msg.payload ?? "unavailable");
  const complete = state === "ready" && Array.isArray(pending) && !targets.some((target) => pending.includes(target));
  const reclaimableBytes = Number(msg.data?.attributes?.reclaimable_bytes);
  const reclaimablePercent = Number(msg.data?.attributes?.reclaimable_percent);
  const minBytes = Number(retention.repackMinBytes);
  const minPercent = Number(retention.repackMinPercent);
  const metricsValid = Number.isFinite(reclaimableBytes) && reclaimableBytes >= 0
      && Number.isFinite(reclaimablePercent) && reclaimablePercent >= 0
      && Number.isFinite(minBytes) && minBytes > 0
      && Number.isFinite(minPercent) && minPercent > 0;
  const worthwhile = metricsValid && reclaimableBytes >= minBytes && reclaimablePercent >= minPercent;
  if (TEST) {
      return [null, null, { ...msg, payload: { simulated: true, dispatched: false, action: "recorder.purge", repack: worthwhile, ready: complete, metrics_valid: metricsValid } }];
  }
  if (!complete || !metricsValid) {
      node.status({ fill: "blue", shape: "ring", text: complete ? "aguardando métricas do Recorder" : "aguardando fila de purge" });
      return [null, msg, null];
  }
  const active = flow.get("recorder_retention_active_cycle_v1", "persistent");
  if (!active || active.id !== retention.cycleId || ["repack_queued", "repack_skipped"].includes(active.phase)) return [null, null, null];
  if (!worthwhile) {
      flow.set("recorder_retention_active_cycle_v1", { ...active, phase: "repack_skipped", reclaimableBytes, reclaimablePercent }, "persistent");
      node.status({ fill: "green", shape: "ring", text: "repack dispensado: pouco espaço livre" });
      return [null, null, null];
  }
  flow.set("recorder_retention_active_cycle_v1", { ...active, phase: "repack_queued" }, "persistent");
  node.status({ fill: "green", shape: "dot", text: "fila concluída; repack solicitado" });
  const keepDays = Number(retention.compactRetentionDays);
  if (!Number.isInteger(keepDays)) {
      node.error("recorder_retention: retenção compacta ausente no ciclo", msg);
      return [null, null, null];
  }
  return [{ ...msg, payload: { keep_days: keepDays, repack: true, apply_filter: false } }, null, null];
}

export function recorderRepackFunctionSource() {
  const source = evaluateRepack.toString();
  return source.slice(source.indexOf('\n') + 1, source.lastIndexOf('\n')).split('\n').map(line => line.slice(2)).join('\n');
}

export const recorderSimulationCases = ['queue_ready', 'queue_pending', 'metrics_missing', 'below_threshold'];

export function simulateRecorderRepack(scenario) {
  if (!recorderSimulationCases.includes(scenario)) throw new Error('unknown_synthetic_scenario');
  const msg = {
    test_mode: true,
    payload: 'ready',
    recorderRetention: {targetKeys: ['fixture'], repackMinBytes: 1024, repackMinPercent: 10},
    data: {attributes: {
      pending_targets: scenario === 'queue_pending' ? ['fixture'] : [],
      reclaimable_bytes: scenario === 'metrics_missing' ? undefined : scenario === 'below_threshold' ? 512 : 2048,
      reclaimable_percent: 20,
    }},
  };
  const noRuntimeAccess = () => { throw new Error('runtime_access_forbidden'); };
  const outputs = evaluateRepack(msg, {get: noRuntimeAccess, set: noRuntimeAccess},
    {status: noRuntimeAccess, error: noRuntimeAccess});
  if (outputs[0] !== null || outputs[1] !== null ||
      outputs[2]?.payload?.simulated !== true || outputs[2]?.payload?.dispatched !== false) {
    throw new Error('dry_run_boundary_unconfirmed');
  }
  return {state: 'simulated', scenario, scope: 'recorder_retention_repack_gate_only',
    input: 'synthetic', ...outputs[2].payload, would_dispatch: outputs[2].payload.ready && outputs[2].payload.repack,
    live_execution_proven: false};
}
