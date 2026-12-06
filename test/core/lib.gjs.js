// Runs in real GJS (`gjs -m test/core/lib.gjs.js`): imports every pure lib module and checks a few results,
// so the lib files are proven to load in the shell's JS engine, not only in node.
import System from 'system';

import {Spring, SpringVec} from '../../extension/lib/spring.js';
import {pickLayout, swap, clickIntent} from '../../extension/lib/priority.js';
import {validateHelperView, validateActivity} from '../../extension/lib/view-model.js';
import {makeGuard} from '../../extension/lib/safety.js';
import {formatClock, formatDuration, formatBytes, formatPercent} from '../../extension/lib/format.js';
import {sizeFor, cornerPath, splitAt, bulgeAt, SPRING_EXPAND} from '../../extension/lib/geometry.js';
import {IslandState} from '../../extension/core/state.js';

let failures = 0;
function check(name, ok) {
    if (!ok) {
        failures++;
        printerr(`FAIL ${name}`);
    } else {
        print(`ok   ${name}`);
    }
}

const s = new Spring({...SPRING_EXPAND, value: 0}).setTarget(100);
for (let i = 0; i < 600 && !s.done; i++)
    s.step(1 / 60);
check('spring settles', s.done && s.value === 100);
const v = new SpringVec({value: {w: 1, h: 2}}).setTarget({w: 5, h: 6});
check('springvec', v.target.w === 5);
const l = pickLayout({music: {}, claude: {}});
check('priority', l.main === 'music' && l.bubble === 'claude' && swap(l).main === 'claude');
check('click intent', clickIntent('idle', null).expand === true);
check('helper view', validateHelperView('{"v":1}')?.claude.running === 0 && validateHelperView('x') === null);
check('activity', validateActivity('hud', {level: 5}).level === 1);
let tripped = false;
const g = makeGuard({maxErrors: 1, onTrip: () => (tripped = true), log: () => {}});
g(() => {
    throw new Error('x');
})();
check('guard', tripped && g.tripped);
check('format', formatClock({hour: 15, minute: 42}) === '3:42' && formatDuration(754000) === '12:34' &&
    formatBytes(12.34e6) === '12.3 MB' && formatPercent(50) === '50%');
check('geometry', sizeFor('expanded', 'music').h === 240 && cornerPath(190, 56, 28).length > 0 &&
    splitAt(1).dx === 12 && bulgeAt(0.3) === 6);
const st = new IslandState();
st.setActivity('notification', {id: '1', title: 't'}, 0);
check('state', st.layout().mainMode === 'drop');

if (failures) {
    printerr(`${failures} failed`);
    System.exit(1);
}
print('lib.gjs.js: all ok');
