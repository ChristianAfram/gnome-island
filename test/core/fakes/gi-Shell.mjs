export default {
	util_get_week_start: () => 1,
	ActionMode: {NONE: 0, NORMAL: 1, OVERVIEW: 2, POPUP: 128},
	BlurMode: {ACTOR: 0, BACKGROUND: 1},
	BlurEffect: class { constructor(p = {}) { Object.assign(this, p); } },
};
