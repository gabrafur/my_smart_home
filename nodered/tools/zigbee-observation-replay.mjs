import assert from "node:assert/strict";
import {harness} from "./startup-replay-harness.mjs";

const epoch = Date.UTC(2026, 0, 1);
const topic = "zigbee2mqtt/bridge/state";
const tab = "monitoramento_zigbee_tab";
const key = "zigbee_network_monitor_state_v1__test";
async function isolated(boot, saved) {
    const h = harness(), flow = h.flowFor(tab);
    await h.run("zigbee_policy_default", {});
    flow.set("zigbee_boot_at__test", epoch + boot);
    if (saved) flow.set(key, saved);
    const run = (id, t, msg) => h.run("zigbee_" + id, {...msg, _zigbee_test:true, monitor_now:epoch+t});
    const status = (t, up) => run("network_observation_normalize",t,
        {status:{fill:up?"green":"red",text:up?"node-red:common.status.connected":"node-red:common.status.disconnected"}});
    const bridge = (t,state,retain=false,fields={}) => run("bridge_state",t,{topic, payload:{state,...fields},retain});
    const sample = (t,retain=false) => run("component_availability",t,
        {topic:"zigbee2mqtt/fixture",payload:{linkquality:120},retain});
    const tick = (t,maintenance=false,scheduled=false) => run("network_cycle_in",t,
        {zigbee_watch_tick:scheduled,zigbee_test_maintenance:{active:maintenance,observed_at:epoch+t}});
    const state = () => flow.get(key);
    const notices = () => h.dry.map(x=>x.msg).filter(m=>m.notification && m.zigbee_state);
    const local = async t => {
        await run("component_availability",t,{topic:"zigbee2mqtt/fixture/availability",payload:"offline",retain:false});
        await run("route_error_normalize",t+1,{payload:{level:"error",message:"Publish 'set' 'state' to 'fixture' failed: NWK_NO_ROUTE"}});
        assert.ok(h.seen.includes("zigbee_component_state_read") || h.seen.includes("zigbee_component_normalize"));
        assert.ok(h.seen.includes("zigbee_route_error_normalize"));
    };
    const verify = () => {
        assert.equal(flow.get("zigbee_network_monitor_state_v1","persistent"),undefined);
        assert.equal(flow.get("zigbee_last_dry_run_v1__test").dispatched,false);
        assert.ok(!h.seen.some(id=>["zigbee_notify_effect","zigbee_mqtt_publish","zigbee_route_recovery_mqtt"].includes(id)));
    };
    return {status,bridge,sample,tick,state,notices,local,verify};
}

// Relative receipt times only. Neither the lost packet nor its retain bit was recorded.
export async function replay(factory=isolated) {
    async function start(boot=0,saved=null,baseline=true) {
        const r=await factory(boot,saved);
        await r.status(boot,true);
        if (baseline) await r.bridge(boot+1,"online");
        return r;
    }
    function expect(r,...titles) {
        const actual=r.notices();
        assert.deepEqual(actual.map(m=>m.notification.title.replace(/^Zigbee: /,"")),titles);
        assert.ok(new Set(actual.map(m=>m.zigbee_state.incident_id)).size<=1);
        r.verify();
    }
    const lost="perda de observação", back="observação restabelecida";
    const down="ponte indisponível", online="ponte disponível";
    let r=await start();
    await r.status(300000,false);
    await r.tick(343879);
    await r.status(353385,true);
    await r.bridge(353385,"online",true);
    await r.tick(413385);
    expect(r,lost);
    assert.doesNotMatch(r.notices()[0].notification.message, /coordenador/);
    assert.equal(r.state().last_outage_at,null);
    await r.sample(419000,true);
    await r.sample(420000);
    await r.tick(479999);
    expect(r,lost);
    await r.tick(480000);
    expect(r,lost,back);
    assert.equal(r.state().observation_duration_s,180);
    assert.equal(r.state().bridge_duration_s,0);

    r=await start();
    await r.bridge(300000,"offline");
    await r.tick(329999);
    expect(r);
    await r.bridge(330000,"offline");
    await r.bridge(348000,"online",false,{timestamp:epoch+332000,expires_at:epoch+340000});
    await r.bridge(350000,"online");
    await r.bridge(355000,"offline",false,{timestamp:epoch+349000});
    await r.tick(409999);
    expect(r,down);
    await r.tick(410000);
    expect(r,down,online);
    assert.equal(r.state().online.at,epoch+350000);

    r=await start();
    await r.status(300000,false);
    await r.tick(330000);
    const deadline=r.state().next_reminder_at;
    await r.status(350000,true);
    await r.bridge(350001,"offline");
    await r.tick(380001);
    assert.equal(r.state().next_reminder_at,deadline);
    await r.status(400000,false);
    await r.status(405000,true);
    await r.bridge(405000,"online",true);
    await r.sample(410000);
    await r.tick(470000);
    assert.ok(r.state().incident_open);
    assert.ok(r.notices().at(-1).notification.message.includes("Observação restabelecida"));
    await r.tick(86730000);
    await r.tick(86730001);
    expect(r,lost,down,down,"lembrete de "+down);
    const reminder = r.notices().at(-1).notification;
    assert.match(reminder.message, /energia e conexão do coordenador/);
    assert.doesNotMatch(reminder.message, /verifique o Zigbee2MQTT e o MQTT/);
    assert.match(reminder.translations.en.message, /coordinator power and connection/);
    assert.notEqual(r.state().restoration.session,r.state().bridge_down.session);

    r=await start();
    await r.local(300000);
    await r.tick(400000);
    expect(r);
    assert.equal(r.state().phase,"online");

    r=await start();
    await r.tick(340000);
    expect(r);
    await r.bridge(350000,"offline");
    await r.tick(380000);
    expect(r,down);
    const saved=r.state();
    r=await start(390000,saved,false);
    await r.bridge(391000,"online",true);
    await r.bridge(530000,"online");
    await r.status(589000,false);
    await r.tick(590000);
    assert.equal(r.state().incident_id,saved.incident_id);
    assert.ok(r.state().incident_open);
    await r.status(595000,true);
    await r.bridge(595001,"online");
    await r.tick(655001);
    expect(r,online);
    assert.equal(r.state().incident_id,saved.incident_id);

    r=await start(0,null,false);
    await r.bridge(0,"offline",true);
    await r.tick(179999);
    expect(r);
    await r.tick(180000);
    expect(r,lost);

    r=await start();
    await r.bridge(300000,"offline");
    await r.tick(330000,true);
    await r.bridge(331000,"online");
    await r.bridge(400000,"offline");
    await r.bridge(429000,"online");
    await r.tick(500000);
    expect(r);

    r=await start();
    await r.tick(10000,false,true);
    await r.tick(200000,false,true);
    expect(r,lost);
    assert.equal(r.state().loss.source,"evaluation_timer");
    console.log("Zigbee: 9 isolated checks passed, no external dispatch.");
}

// With nodes-only deployment the MQTT In can stay connected throughout.
const partial=await isolated(0);
await partial.sample(1000,true);
await partial.tick(180000);
assert.equal(partial.state().kind,"observation");
await partial.sample(181000);
await partial.tick(241000);
assert.equal(partial.state().phase,"observing");
assert.equal(partial.state().last_outage_at,null);
