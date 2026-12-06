import { world } from './world.mjs';

export function getDefault() {
	const rec = name => () => { world.systemCalls.push(name); };
	return {
		canLockScreen: world.systemCan?.lock ?? true, canSuspend: true, canPowerOff: true, canLogout: true,
		activateLockScreen: rec('lock'), activateSuspend: rec('suspend'), activatePowerOff: rec('powerOff'), activateLogout: rec('logout'),
	};
}
