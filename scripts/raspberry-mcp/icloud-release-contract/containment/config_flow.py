"""Containment exposes no authentication effects."""
from homeassistant.config_entries import ConfigFlow

class ContainedFlow(ConfigFlow,domain='icloud'):
    VERSION=1
    async def async_step_user(self,user_input=None):
        return self.async_abort(reason='maintenance_required')
    async def async_step_reauth(self,entry_data):
        return self.async_abort(reason='maintenance_required')
    async def async_step_reauth_confirm(self,user_input=None):
        return self.async_abort(reason='maintenance_required')
