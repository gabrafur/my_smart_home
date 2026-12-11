"""Forward containment: suspend only iCloud, without constructing its client."""
from datetime import timedelta
from functools import partial
import time
from homeassistant.exceptions import ConfigEntryNotReady
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.config_entries import HANDLERS
from . import loaded_proof

PHASES={}
CONFIG_SCHEMA=lambda config:config

def proof_functions():
    from .config_flow import ContainedFlow
    return {'setup':async_setup,'emit_proof':emit_proof,
            'setup_entry':async_setup_entry,'unload':async_unload_entry,
            'flow_user':ContainedFlow.async_step_user,'flow_reauth':ContainedFlow.async_step_reauth,
            'flow_reauth_confirm':ContainedFlow.async_step_reauth_confirm}

async def emit_proof(hass,now=None):
    from .config_flow import ContainedFlow
    # The proof clock is taken before collection, as the loaded adapter does.
    observation_at=time.time()
    functions=proof_functions();phases=list(PHASES.values())
    running=getattr(hass.state,'name',None)=='running'
    bindings=HANDLERS.get('icloud') is ContainedFlow
    await hass.async_add_executor_job(lambda:loaded_proof.publish(
        hass.config.config_dir,functions,ha_running=running,phases=phases,bindings_valid=bindings,
        native_contract=None,observation_at=observation_at))

async def async_setup(hass,config):
    if 'icloud_manual_proof_timer' not in hass.data:
        hass.data['icloud_manual_proof_timer']=async_track_time_interval(
            hass,partial(emit_proof,hass),timedelta(seconds=30))
    await emit_proof(hass)
    return True

async def async_setup_entry(hass,entry):
    # Opaque entry id is used only in RAM; never read entry.data or runtime_data.
    PHASES[entry.entry_id]='entry_contained'
    await emit_proof(hass)
    raise ConfigEntryNotReady('iCloud suspended by reviewed maintenance containment')

async def async_unload_entry(hass,entry):
    PHASES.pop(entry.entry_id,None)
    return True
