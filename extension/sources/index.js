// One import for CORE: every source class by name, and every action of every source in one object.
// Each source: new Source(emit, ctx), start(), stop(). ctx = {settings, registry?, getAnchor?}. Action names are full ('media.playPause').
import {MprisSource, actions as mprisActions} from './mpris.js';
import {OsdSource} from './osd.js';
import {NotificationsSource, actions as notificationActions} from './notifications.js';
import {PrivacySource} from './privacy.js';
import {PowerSource} from './power.js';
import {HelperClient, actions as helperActions} from './helper-client.js';
import {ControlSource, actions as controlActions} from './control.js';

export const SOURCE_CLASSES = {
	mpris: MprisSource,
	osd: OsdSource,
	notifications: NotificationsSource,
	privacy: PrivacySource,
	power: PowerSource,
	helper: HelperClient,
	control: ControlSource,
};

export const SOURCE_ACTIONS = {...mprisActions, ...notificationActions, ...helperActions, ...controlActions};

export {MprisSource, OsdSource, NotificationsSource, PrivacySource, PowerSource, HelperClient, ControlSource};
